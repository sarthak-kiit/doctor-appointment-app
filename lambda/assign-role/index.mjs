// Runs once, when a new user confirms their email. Puts them in the Cognito
// group (role) they chose at sign-up. "admin" can never be chosen this way.
import {
  CognitoIdentityProviderClient, AdminAddUserToGroupCommand,
} from '@aws-sdk/client-cognito-identity-provider';

const cognito = new CognitoIdentityProviderClient({});

export const chooseRole = (requested) => (requested === 'doctor' ? 'doctor' : 'patient');

export async function handler(event) {
  // The same trigger also fires after a password reset; ignore that.
  if (event.triggerSource === 'PostConfirmation_ConfirmSignUp') {
    await cognito.send(new AdminAddUserToGroupCommand({
      UserPoolId: event.userPoolId,
      Username: event.userName,
      GroupName: chooseRole(event.request.userAttributes['custom:role']),
    }));
  }
  return event;
}
