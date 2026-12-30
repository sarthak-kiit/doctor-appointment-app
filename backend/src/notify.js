import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import {
  SchedulerClient, CreateScheduleCommand, DeleteScheduleCommand,
} from '@aws-sdk/client-scheduler';

const HOUR = 3_600_000;

// One day before; for later bookings, one hour before; otherwise no reminder.
export function reminderTime(start, now) {
  for (const hours of [24, 1]) {
    const at = new Date(start.getTime() - hours * HOUR);
    if (at.getTime() > now.getTime() + 5 * 60_000) return at;
  }
  return null;
}

// Only what the email needs. The patient's medical need is never sent.
export function emailDetail(appointment, timeZone) {
  return {
    appointmentId: appointment._id,
    patientEmail: appointment.patient.email,
    patientName: appointment.patient.name,
    doctorName: appointment.doctor.name,
    departmentName: appointment.doctor.departmentName,
    start: appointment.start.toISOString(),
    timeZone,
  };
}

export function awsNotifier(config) {
  const events = new EventBridgeClient({});
  const scheduler = new SchedulerClient({});
  const scheduleName = (appointment) => `appointment-${appointment._id}`;

  async function publish(type, detail) {
    const result = await events.send(new PutEventsCommand({
      Entries: [{
        EventBusName: config.eventBusName,
        Source: 'doctor-app',
        DetailType: type,
        Detail: JSON.stringify(detail),
      }],
    }));
    if (result.FailedEntryCount) {
      throw new Error(`EventBridge rejected ${type}: ${result.Entries[0].ErrorCode}`);
    }
  }

  const removeReminder = (appointment) => scheduler.send(new DeleteScheduleCommand({
    Name: scheduleName(appointment), GroupName: config.scheduleGroup,
  })).catch((error) => {
    if (error.name !== 'ResourceNotFoundException') throw error;
  });

  return {
    removeReminder,

    async booked(appointment) {
      const detail = emailDetail(appointment, config.timeZone);
      const jobs = [publish('AppointmentBooked', detail)];
      const at = reminderTime(appointment.start, new Date());
      if (at) {
        jobs.push(scheduler.send(new CreateScheduleCommand({
          Name: scheduleName(appointment),
          GroupName: config.scheduleGroup,
          ScheduleExpression: `at(${at.toISOString().slice(0, 19)})`,
          ScheduleExpressionTimezone: 'UTC',
          FlexibleTimeWindow: { Mode: 'OFF' },
          ActionAfterCompletion: 'DELETE',
          Target: {
            Arn: config.reminderLambdaArn,
            RoleArn: config.schedulerRoleArn,
            Input: JSON.stringify({ 'detail-type': 'AppointmentReminder', detail }),
          },
        })));
      }
      await settle(jobs);
    },

    async cancelled(appointment, cancelledBy) {
      await settle([
        publish('AppointmentCancelled', { ...emailDetail(appointment, config.timeZone), cancelledBy }),
        removeReminder(appointment),
      ]);
    },
  };
}

// Let every job finish, then report the failures together.
async function settle(jobs) {
  const failed = (await Promise.allSettled(jobs)).filter((r) => r.status === 'rejected');
  if (failed.length) throw new AggregateError(failed.map((r) => r.reason), failed.map((r) => r.reason.message).join('; '));
}
