const path = require('node:path');
const cdk = require('aws-cdk-lib');
const cloudfront = require('aws-cdk-lib/aws-cloudfront');
const origins = require('aws-cdk-lib/aws-cloudfront-origins');
const cloudwatch = require('aws-cdk-lib/aws-cloudwatch');
const cwActions = require('aws-cdk-lib/aws-cloudwatch-actions');
const cognito = require('aws-cdk-lib/aws-cognito');
const docdb = require('aws-cdk-lib/aws-docdb');
const ec2 = require('aws-cdk-lib/aws-ec2');
const ecs = require('aws-cdk-lib/aws-ecs');
const elb = require('aws-cdk-lib/aws-elasticloadbalancingv2');
const events = require('aws-cdk-lib/aws-events');
const targets = require('aws-cdk-lib/aws-events-targets');
const iam = require('aws-cdk-lib/aws-iam');
const lambda = require('aws-cdk-lib/aws-lambda');
const logs = require('aws-cdk-lib/aws-logs');
const s3 = require('aws-cdk-lib/aws-s3');
const s3deploy = require('aws-cdk-lib/aws-s3-deployment');
const scheduler = require('aws-cdk-lib/aws-scheduler');
const ses = require('aws-cdk-lib/aws-ses');
const sns = require('aws-cdk-lib/aws-sns');
const subscriptions = require('aws-cdk-lib/aws-sns-subscriptions');
const cr = require('aws-cdk-lib/custom-resources');

const root = path.join(__dirname, '..', '..');
const API_PORT = 8080;

class DoctorAppStack extends cdk.Stack {
  constructor(scope, id, { senderEmail, alertEmail, timeZone, ...props }) {
    super(scope, id, props);

    // ---------- Network ----------
    // One NAT gateway keeps the cost down; use two for high availability.
    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 1,
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'app', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
        { name: 'data', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
      gatewayEndpoints: { S3: { service: ec2.GatewayVpcEndpointAwsService.S3 } },
    });

    // ---------- Cognito: login + role ----------
    const assignRole = this.lambdaFunction('AssignRole', 'assign-role');
    const userPool = new cognito.UserPool(this, 'UserPool', {
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      signInCaseSensitive: false,
      autoVerify: { email: true },
      keepOriginal: { email: true }, // a new address counts only once it is verified
      standardAttributes: { email: { required: true, mutable: true } },
      customAttributes: { role: new cognito.StringAttribute({ mutable: false, maxLen: 10 }) },
      passwordPolicy: {
        minLength: 10, requireDigits: true, requireLowercase: true, requireUppercase: false, requireSymbols: false,
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      lambdaTriggers: { postConfirmation: assignRole },
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    for (const role of ['admin', 'doctor', 'patient']) {
      new cognito.CfnUserPoolGroup(this, `Group-${role}`, { userPoolId: userPool.userPoolId, groupName: role });
    }
    // A separate policy, because the pool already refers to the function.
    new iam.Policy(this, 'AssignRolePolicy', {
      roles: [assignRole.role],
      statements: [new iam.PolicyStatement({
        actions: ['cognito-idp:AdminAddUserToGroup'], resources: [userPool.userPoolArn],
      })],
    });
    const userPoolClient = userPool.addClient('WebClient', {
      generateSecret: false,
      authFlows: { userPassword: true },
      preventUserExistenceErrors: true,
      disableOAuth: true,
      idTokenValidity: cdk.Duration.hours(1),
      accessTokenValidity: cdk.Duration.hours(1),
      refreshTokenValidity: cdk.Duration.days(7),
      writeAttributes: new cognito.ClientAttributes()
        .withStandardAttributes({ email: true }).withCustomAttributes('role'),
    });

    // ---------- S3 private storage: doctor certificates ----------
    const certificates = new s3.Bucket(this, 'Certificates', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // ---------- DocumentDB: profiles, slots, bookings ----------
    const database = new docdb.DatabaseCluster(this, 'Database', {
      engineVersion: '5.0.0',
      masterUser: { username: 'appadmin' },
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T3, ec2.InstanceSize.MEDIUM),
      instances: 1,
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      storageEncrypted: true,
      backup: { retention: cdk.Duration.days(7) },
      removalPolicy: cdk.RemovalPolicy.SNAPSHOT,
    });

    // ---------- EventBridge + Lambda + SES: emails and reminders ----------
    new ses.EmailIdentity(this, 'Sender', { identity: ses.Identity.email(senderEmail) });
    const sendEmail = this.lambdaFunction('SendEmail', 'send-email', { SENDER_EMAIL: senderEmail });
    sendEmail.addToRolePolicy(new iam.PolicyStatement({
      actions: ['ses:SendEmail'],
      // In the SES sandbox the recipient's identity is checked too, hence the *.
      resources: [this.formatArn({ service: 'ses', resource: 'identity', resourceName: '*' })],
      conditions: { StringEquals: { 'ses:FromAddress': senderEmail } },
    }));
    const bus = new events.EventBus(this, 'Bus');
    new events.Rule(this, 'EmailRule', {
      eventBus: bus,
      eventPattern: { source: ['doctor-app'], detailType: ['AppointmentBooked', 'AppointmentCancelled'] },
      targets: [new targets.LambdaFunction(sendEmail, { retryAttempts: 3 })],
    });
    const scheduleGroup = new scheduler.CfnScheduleGroup(this, 'Reminders', { name: `${this.stackName}-reminders` });
    const schedulerRole = new iam.Role(this, 'SchedulerRole', {
      assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com', {
        conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
      }),
    });
    sendEmail.grantInvoke(schedulerRole);

    // ---------- ECS Fargate: matching + booking code ----------
    const cluster = new ecs.Cluster(this, 'Cluster', { vpc });
    const apiLogs = new logs.LogGroup(this, 'ApiLogs', {
      retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    const task = new ecs.FargateTaskDefinition(this, 'ApiTask', {
      cpu: 256,
      memoryLimitMiB: 512,
      runtimePlatform: {
        cpuArchitecture: ecs.CpuArchitecture.X86_64,
        operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
      },
    });
    task.addContainer('api', {
      image: ecs.ContainerImage.fromAsset(path.join(root, 'backend'), {
        platform: require('aws-cdk-lib/aws-ecr-assets').Platform.LINUX_AMD64,
      }),
      portMappings: [{ containerPort: API_PORT }],
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'api', logGroup: apiLogs }),
      environment: {
        PORT: String(API_PORT),
        APP_TIMEZONE: timeZone,
        DB_HOST: database.clusterEndpoint.hostname,
        DB_PORT: cdk.Tokenization.stringifyNumber(database.clusterEndpoint.port),
        DB_CA_FILE: '/app/global-bundle.pem',
        USER_POOL_ID: userPool.userPoolId,
        USER_POOL_CLIENT_ID: userPoolClient.userPoolClientId,
        CERTIFICATE_BUCKET: certificates.bucketName,
        EVENT_BUS_NAME: bus.eventBusName,
        REMINDER_LAMBDA_ARN: sendEmail.functionArn,
        SCHEDULER_ROLE_ARN: schedulerRole.roleArn,
        SCHEDULE_GROUP: scheduleGroup.name,
      },
      secrets: {
        DB_USER: ecs.Secret.fromSecretsManager(database.secret, 'username'),
        DB_PASSWORD: ecs.Secret.fromSecretsManager(database.secret, 'password'),
      },
    });
    certificates.grantRead(task.taskRole, 'certificates/*');
    certificates.grantPut(task.taskRole, 'certificates/*');
    bus.grantPutEventsTo(task.taskRole);
    task.addToTaskRolePolicy(new iam.PolicyStatement({
      actions: ['scheduler:CreateSchedule', 'scheduler:DeleteSchedule'],
      resources: [this.formatArn({
        service: 'scheduler', resource: 'schedule', resourceName: `${scheduleGroup.name}/*`,
      })],
    }));
    task.addToTaskRolePolicy(new iam.PolicyStatement({
      actions: ['iam:PassRole'],
      resources: [schedulerRole.roleArn],
      conditions: { StringEquals: { 'iam:PassedToService': 'scheduler.amazonaws.com' } },
    }));

    const service = new ecs.FargateService(this, 'Api', {
      cluster,
      taskDefinition: task,
      desiredCount: 1,
      minHealthyPercent: 100,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      circuitBreaker: { rollback: true },
      healthCheckGracePeriod: cdk.Duration.minutes(2),
    });
    // Only the service itself waits. If its security group waited too, it would
    // wait for a database rule that refers to that same group.
    service.node.findChild('Service').node.addDependency(database);
    database.connections.allowDefaultPortFrom(service, 'API to database');

    // ---------- Load balancer: private, reachable only through CloudFront ----------
    const alb = new elb.ApplicationLoadBalancer(this, 'LoadBalancer', {
      vpc, internetFacing: false, vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
    });
    const listener = alb.addListener('Http', { port: 80, open: false });
    const apiTargets = listener.addTargets('Api', {
      port: API_PORT,
      protocol: elb.ApplicationProtocol.HTTP,
      targets: [service],
      healthCheck: { path: '/healthz' },
      deregistrationDelay: cdk.Duration.seconds(30),
    });
    const prefixList = new cr.AwsCustomResource(this, 'CloudFrontPrefixList', {
      onUpdate: {
        service: 'EC2',
        action: 'describeManagedPrefixLists',
        parameters: {
          Filters: [{ Name: 'prefix-list-name', Values: ['com.amazonaws.global.cloudfront.origin-facing'] }],
        },
        outputPaths: ['PrefixLists.0.PrefixListId'],
        physicalResourceId: cr.PhysicalResourceId.of('cloudfront-origin-facing'),
      },
      policy: cr.AwsCustomResourcePolicy.fromSdkCalls({ resources: cr.AwsCustomResourcePolicy.ANY_RESOURCE }),
      installLatestAwsSdk: false,
    });
    alb.connections.allowFrom(
      ec2.Peer.prefixList(prefixList.getResponseField('PrefixLists.0.PrefixListId')),
      ec2.Port.tcp(80),
      'CloudFront only',
    );

    // ---------- CloudFront + S3: shows the website ----------
    const website = new s3.Bucket(this, 'Website', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    const securityHeaders = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
      securityHeadersBehavior: {
        contentSecurityPolicy: {
          override: true,
          contentSecurityPolicy: [
            "default-src 'self'",
            `connect-src 'self' https://cognito-idp.${this.region}.amazonaws.com`,
            "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
          ].join('; '),
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.SAME_ORIGIN, override: true },
        strictTransportSecurity: { accessControlMaxAge: cdk.Duration.days(365), override: true },
      },
    });
    const distribution = new cloudfront.Distribution(this, 'Cdn', {
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(website),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: securityHeaders,
      },
      additionalBehaviors: {
        '/api/*': {
          origin: origins.VpcOrigin.withApplicationLoadBalancer(alb, {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
          }),
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          responseHeadersPolicy: securityHeaders,
        },
      },
    });
    const webConfig = this.toJsonString({
      local: false, region: this.region, userPoolClientId: userPoolClient.userPoolClientId, timeZone,
    });
    new s3deploy.BucketDeployment(this, 'WebsiteFiles', {
      destinationBucket: website,
      sources: [
        s3deploy.Source.asset(path.join(root, 'frontend')),
        s3deploy.Source.data('config.js', `window.APP_CONFIG = ${webConfig};`),
      ],
      cacheControl: [s3deploy.CacheControl.fromString('no-cache')],
      distribution,
    });

    // ---------- CloudWatch: error logs and alerts ----------
    const alerts = new sns.Topic(this, 'Alerts', { enforceSSL: true });
    alerts.addSubscription(new subscriptions.EmailSubscription(alertEmail));
    alerts.grantPublish(new iam.ServicePrincipal('cloudwatch.amazonaws.com', {
      conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
    }));
    const period = cdk.Duration.minutes(5);
    const apiErrors = apiLogs.addMetricFilter('ApiErrors', {
      filterPattern: logs.FilterPattern.stringValue('$.level', '=', 'ERROR'),
      metricNamespace: this.stackName,
      metricName: 'ApiErrors',
    });
    const alarms = {
      ApiErrorsAlarm: apiErrors.metric({ statistic: 'Sum', period }),
      EmailErrorsAlarm: sendEmail.metricErrors({ period }),
      SignUpErrorsAlarm: assignRole.metricErrors({ period }),
    };
    for (const [name, metric] of Object.entries(alarms)) {
      new cloudwatch.Alarm(this, name, {
        metric,
        threshold: 1,
        evaluationPeriods: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new cwActions.SnsAction(alerts));
    }
    // Also catches an API that keeps crashing at start-up and so reports nothing.
    new cloudwatch.Alarm(this, 'ApiDownAlarm', {
      metric: apiTargets.metrics.healthyHostCount({ period, statistic: 'Minimum' }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.BREACHING,
    }).addAlarmAction(new cwActions.SnsAction(alerts));

    new cdk.CfnOutput(this, 'WebsiteUrl', { value: `https://${distribution.distributionDomainName}` });
    new cdk.CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId });
  }

  lambdaFunction(id, folder, environment) {
    return new lambda.Function(this, id, {
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(root, 'lambda', folder)),
      timeout: cdk.Duration.seconds(5),
      environment,
      logGroup: new logs.LogGroup(this, `${id}Logs`, {
        retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
    });
  }
}

module.exports = { DoctorAppStack };
