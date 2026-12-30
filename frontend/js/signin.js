import * as session from './session.js';
import { field, form, h, title, toast } from './ui.js';

const email = (value) => field('Email', 'email', { type: 'email', autocomplete: 'email', value });
const newPassword = () => field('Password', 'password', {
  type: 'password', autocomplete: 'new-password', minlength: 10,
}, '(at least 10 characters, with a letter and a number)');
const code = () => field('Code from the email', 'code', { inputmode: 'numeric', autocomplete: 'one-time-code' });

// show(...elements) replaces the page; done() runs after signing in.
export function signInPage(show, done) {
  const link = (label, go) => h('button', { type: 'button', class: 'link', onclick: go }, label);
  const page = (heading, text, ...content) => show(title(heading, text), h('div', { class: 'card' }, ...content));

  if (session.isLocal) {
    page(
      'Find the right doctor',
      'Local test mode: no password. Try each role with a different email.',
      form([
        email(),
        field('Role', 'role', { options: [['patient', 'Patient'], ['doctor', 'Doctor'], ['admin', 'Admin']] }),
      ], 'Sign in', async (v) => {
        await session.localSignIn(v.email, v.role);
        await done();
      }),
    );
    return;
  }

  function login(address) {
    page(
      'Find the right doctor',
      'Tell us what you need, see who is free, and book.',
      form([
        email(address),
        field('Password', 'password', { type: 'password', autocomplete: 'current-password' }),
      ], 'Sign in', async (v) => {
        try {
          await session.signIn(v.email, v.password);
        } catch (error) {
          if (error.code !== 'UserNotConfirmedException') throw error;
          confirm(v.email); // an earlier code may still work, even if resending fails
          await session.resendCode(v.email);
          return;
        }
        await done();
      }),
      h('p', {}, link('Create an account', register), ' ', link('Forgot password', forgot)),
    );
  }

  function register() {
    page(
      'Create an account',
      'Doctors are checked by the admin before patients can see them.',
      form([
        field('I am a', 'role', { options: [['patient', 'Patient'], ['doctor', 'Doctor']] }),
        email(),
        newPassword(),
      ], 'Create account', async (v) => {
        await session.signUp(v.email, v.password, v.role);
        confirm(v.email);
      }),
      h('p', {}, link('I already have an account', () => login())),
    );
  }

  function confirm(address) {
    page('Check your email', `We sent a code to ${address}.`, form([code()], 'Confirm', async (v) => {
      await session.confirmSignUp(address, v.code.trim());
      toast('Email confirmed. Please sign in');
      login(address);
    }), h('p', {}, link('Send a new code', async () => {
      try {
        await session.resendCode(address);
        toast('New code sent');
      } catch (error) { toast(error.message, true); }
    })));
  }

  function forgot() {
    page('Reset your password', 'We will email you a code.', form([email()], 'Send code', async (v) => {
      await session.forgotPassword(v.email);
      page('Choose a new password', `Use the code sent to ${v.email}.`, form([code(), newPassword()], 'Save password', async (w) => {
        await session.resetPassword(v.email, w.code.trim(), w.password);
        toast('Password changed. Please sign in');
        login(v.email);
      }));
    }), h('p', {}, link('Back to sign in', () => login())));
  }

  login();
}
