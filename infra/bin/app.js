const cdk = require('aws-cdk-lib');
const { DoctorAppStack } = require('../lib/stack');

const app = new cdk.App();
const email = (name) => {
  const value = app.node.tryGetContext(name);
  if (!value || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) {
    throw new Error(`Pass an email address with: -c ${name}=you@example.com`);
  }
  return value;
};

new DoctorAppStack(app, 'DoctorAppointmentApp', {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION },
  senderEmail: email('senderEmail'),
  alertEmail: email('alertEmail'),
  timeZone: app.node.tryGetContext('timeZone'),
});
