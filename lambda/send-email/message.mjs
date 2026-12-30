export function buildMessage(type, d) {
  const when = new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'full', timeStyle: 'short', timeZone: d.timeZone,
  }).format(new Date(d.start));
  const details = `Doctor: ${d.doctorName}\nDepartment: ${d.departmentName}\nWhen: ${when}`;
  const hello = `Hello ${d.patientName},\n\n`;

  switch (type) {
    case 'AppointmentBooked':
      return {
        subject: 'Your appointment is booked',
        body: `${hello}Your appointment is booked.\n\n${details}\n\nIf you cannot come, please cancel it in the app so that someone else can use the slot.`,
      };
    case 'AppointmentReminder':
      return {
        subject: 'Reminder: your upcoming appointment',
        body: `${hello}This is a reminder of your appointment.\n\n${details}`,
      };
    case 'AppointmentCancelled':
      return {
        subject: 'Your appointment is cancelled',
        body: `${hello}${d.cancelledBy === 'doctor'
          ? 'The doctor had to cancel your appointment. Please pick another slot in the app.'
          : 'You cancelled your appointment.'}\n\n${details}`,
      };
    default:
      throw new Error(`Unknown message type ${type}`);
  }
}
