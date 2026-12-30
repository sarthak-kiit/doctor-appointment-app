// Sign-in (Cognito) and calls to the API.
const config = window.APP_CONFIG;
const KEY = 'session';
let session = JSON.parse(sessionStorage.getItem(KEY) || 'null');

export const isLocal = config.local;
export const timeZone = config.timeZone;
export const signedIn = () => Boolean(session);

function save(value) {
  session = value;
  if (value) sessionStorage.setItem(KEY, JSON.stringify(value));
  else sessionStorage.removeItem(KEY);
}
// Reloading drops everything held in memory and any request still running,
// so nothing of this user can reach the next one.
export function endSession(notice = '') {
  save(null);
  if (notice) sessionStorage.setItem('notice', notice);
  window.location.replace('/');
}
export function takeNotice() {
  const notice = sessionStorage.getItem('notice');
  sessionStorage.removeItem('notice');
  return notice;
}

class ApiError extends Error {
  constructor(message, code, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function cognito(action, body) {
  const res = await fetch(`https://cognito-idp.${config.region}.amazonaws.com/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-amz-json-1.1',
      'X-Amz-Target': `AWSCognitoIdentityProviderService.${action}`,
    },
    body: JSON.stringify({ ClientId: config.userPoolClientId, ...body }),
  });
  const data = await res.json();
  if (!res.ok) throw new ApiError(data.message || 'Sign-in failed', (data.__type || '').split('#').pop(), res.status);
  return data;
}

export async function signIn(email, password) {
  const { AuthenticationResult: result } = await cognito('InitiateAuth', {
    AuthFlow: 'USER_PASSWORD_AUTH', AuthParameters: { USERNAME: email, PASSWORD: password },
  });
  if (!result) throw new ApiError('This account still has a temporary password. Ask the admin to set a permanent one');
  save({ token: result.IdToken, refresh: result.RefreshToken });
}

export const signUp = (email, password, role) => cognito('SignUp', {
  Username: email,
  Password: password,
  UserAttributes: [{ Name: 'email', Value: email }, { Name: 'custom:role', Value: role }],
});
export const confirmSignUp = (email, code) => cognito('ConfirmSignUp', { Username: email, ConfirmationCode: code });
export const resendCode = (email) => cognito('ResendConfirmationCode', { Username: email });
export const forgotPassword = (email) => cognito('ForgotPassword', { Username: email });
export const resetPassword = (email, code, password) => cognito('ConfirmForgotPassword', {
  Username: email, ConfirmationCode: code, Password: password,
});

export async function localSignIn(email, role) {
  const res = await fetch('/dev/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, role }),
  });
  const data = await res.json();
  if (!res.ok) throw new ApiError(data.error);
  save({ token: data.token });
}

let refreshing;
function refresh() {
  const started = session;
  refreshing ??= cognito('InitiateAuth', {
    AuthFlow: 'REFRESH_TOKEN_AUTH', AuthParameters: { REFRESH_TOKEN: started.refresh },
  }).then(({ AuthenticationResult: result }) => {
    // Never bring back a session that was signed out in the meantime.
    if (session === started) save({ ...started, token: result.IdToken });
  })
    .finally(() => { refreshing = null; });
  return refreshing;
}

export async function api(method, path, body, { blob = false } = {}) {
  const isFile = body instanceof Blob;
  const send = () => fetch(`/api${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${session?.token}`,
      ...(body && { 'Content-Type': isFile ? 'application/octet-stream' : 'application/json' }),
    },
    body: isFile ? body : body && JSON.stringify(body),
  });
  let res = await send();
  if (res.status === 401 && session?.refresh) {
    try {
      await refresh();
      res = await send();
    } catch (error) {
      // Only a refused token means signed out; a network problem does not.
      if (error.code !== 'NotAuthorizedException') throw error;
    }
  }
  if (res.ok) {
    if (res.status === 204) return null;
    return blob ? res.blob() : res.json();
  }
  const error = await res.json().catch(() => ({}));
  if (res.status === 401) {
    endSession(error.error);
  }
  throw new ApiError(error.error || 'Something went wrong. Please try again', error.code, res.status);
}
