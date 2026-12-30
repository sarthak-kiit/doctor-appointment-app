import { CognitoJwtVerifier } from 'aws-jwt-verify';

const ROLES = ['admin', 'doctor', 'patient'];

// Each verifier turns a bearer token into { id, email, role }, or throws.
export function cognitoVerifier({ userPoolId, userPoolClientId }) {
  const verifier = CognitoJwtVerifier.create({
    userPoolId, clientId: userPoolClientId, tokenUse: 'id',
  });
  return async (token) => {
    const claims = await verifier.verify(token);
    // Otherwise a user could switch to someone else's address and have us email it.
    if (claims.email_verified !== true) throw new Error('Email is not verified');
    const groups = claims['cognito:groups'] || [];
    return { id: claims.sub, email: claims.email, role: ROLES.find((r) => groups.includes(r)) };
  };
}
