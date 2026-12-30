const test = require('node:test');
const assert = require('node:assert/strict');
const cdk = require('aws-cdk-lib');
const { Template, Match } = require('aws-cdk-lib/assertions');
const { DoctorAppStack } = require('../lib/stack');

const template = Template.fromStack(new DoctorAppStack(new cdk.App(), 'Test', {
  senderEmail: 'sender@example.com', alertEmail: 'alerts@example.com', timeZone: 'Asia/Kolkata',
})); // also fails if resources depend on each other in a circle

test('has every AWS service in the diagram', () => {
  for (const type of [
    'AWS::CloudFront::Distribution', 'AWS::CloudFront::VpcOrigin', 'AWS::S3::Bucket',
    'AWS::ElasticLoadBalancingV2::LoadBalancer', 'AWS::ECS::Service', 'AWS::DocDB::DBCluster',
    'AWS::Cognito::UserPool', 'AWS::CloudWatch::Alarm', 'AWS::Events::Rule',
    'AWS::Scheduler::ScheduleGroup', 'AWS::Lambda::Function', 'AWS::SES::EmailIdentity',
  ]) assert.ok(Object.keys(template.findResources(type)).length > 0, `${type} is missing`);
});

test('the load balancer is private and nothing is open to the internet', () => {
  template.hasResourceProperties('AWS::ElasticLoadBalancingV2::LoadBalancer', { Scheme: 'internal' });
  const groups = Object.values(template.findResources('AWS::EC2::SecurityGroup'));
  for (const group of groups) {
    for (const rule of group.Properties.SecurityGroupIngress || []) assert.notEqual(rule.CidrIp, '0.0.0.0/0');
  }
});

test('every bucket blocks public access and the database is encrypted', () => {
  template.allResourcesProperties('AWS::S3::Bucket', {
    PublicAccessBlockConfiguration: Match.objectLike({ BlockPublicPolicy: true, RestrictPublicBuckets: true }),
  });
  template.hasResourceProperties('AWS::DocDB::DBCluster', { StorageEncrypted: true });
});

test('alarms are allowed to send email', () => {
  template.hasResourceProperties('AWS::SNS::TopicPolicy', {
    PolicyDocument: Match.objectLike({
      Statement: Match.arrayWith([Match.objectLike({
        Effect: 'Allow', Action: 'sns:Publish', Principal: { Service: 'cloudwatch.amazonaws.com' },
      })]),
    }),
  });
});

test('there is a Cognito group for each role', () => {
  for (const GroupName of ['admin', 'doctor', 'patient']) {
    template.hasResourceProperties('AWS::Cognito::UserPoolGroup', { GroupName });
  }
});
