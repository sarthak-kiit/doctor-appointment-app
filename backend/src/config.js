const env = process.env;

function required(name) {
  if (!env[name]) throw new Error(`Missing environment variable ${name}`);
  return env[name];
}

export function loadConfig() {
  const local = env.APP_MODE === 'local';
  // Local mode has password-free sign-in, so it must never run in production.
  if (local && env.NODE_ENV === 'production') {
    throw new Error('APP_MODE=local is not allowed when NODE_ENV=production');
  }

  const common = {
    local,
    port: Number(env.PORT || (local ? 3000 : 8080)),
    timeZone: env.APP_TIMEZONE || 'Asia/Kolkata',
  };
  if (local) return { ...common, dataDir: env.LOCAL_DATA_DIR || '.local' };

  return {
    ...common,
    db: {
      host: required('DB_HOST'),
      port: Number(env.DB_PORT || 27017),
      user: required('DB_USER'),
      password: required('DB_PASSWORD'),
      caFile: required('DB_CA_FILE'),
    },
    userPoolId: required('USER_POOL_ID'),
    userPoolClientId: required('USER_POOL_CLIENT_ID'),
    certificateBucket: required('CERTIFICATE_BUCKET'),
    eventBusName: required('EVENT_BUS_NAME'),
    reminderLambdaArn: required('REMINDER_LAMBDA_ARN'),
    schedulerRoleArn: required('SCHEDULER_ROLE_ARN'),
    scheduleGroup: required('SCHEDULE_GROUP'),
  };
}
