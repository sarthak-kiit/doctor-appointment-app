import { api } from './session.js';
import {
  badge, button, empty, field, form, h, showDate, showDay, showTime, title, toast, today,
} from './ui.js';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const departmentOptions = async () => [
  ['', 'Choose…'], ...(await api('GET', '/departments')).map((d) => [d.id, d.name]),
];

// Each page gets { me, show, go, setMe } and calls show(...elements).

// ---------- Patient ----------
async function patientDetails({ me, show, go, setMe }) {
  show(
    title('Your details', 'The doctor sees these with your booking.'),
    h('div', { class: 'card' }, form([
      field('Full name', 'name', { value: me.name, maxlength: 100, autocomplete: 'name' }),
      h('div', { class: 'grid' },
        field('Phone', 'phone', { type: 'tel', value: me.phone, autocomplete: 'tel' }),
        field('Date of birth', 'birthDate', { type: 'date', value: me.birthDate, max: today() })),
    ], 'Save details', async (v) => {
      const first = !me.name;
      setMe(await api('PUT', '/patient/profile', v));
      toast('Details saved');
      if (first) go('find');
    })),
  );
}

let search = {}; // remembered while moving between tabs
async function findDoctor(ctx) {
  const { me, show, go } = ctx;
  if (!me.name) {
    go('details');
    return;
  }
  const results = h('div');
  let searchForm;
  const options = await departmentOptions();

  async function load() {
    const doctors = await api('GET', `/doctors?departmentId=${encodeURIComponent(search.departmentId)}`);
    results.replaceChildren(...(doctors.length
      ? doctors.map((d) => doctorCard(d))
      : [empty('No doctor in this department has a free slot in the next two weeks. Try again later or choose another department.')]));
  }

  function doctorCard(doctor) {
    const byDay = Map.groupBy
      ? Map.groupBy(doctor.slots, showDay)
      : doctor.slots.reduce((m, s) => m.set(showDay(s), [...(m.get(showDay(s)) || []), s]), new Map());
    const times = h('div', { class: 'choices' });
    const confirm = h('div');
    const press = (group, chosen) => {
      for (const b of group.children) b.setAttribute('aria-pressed', b === chosen);
    };
    const days = h('div', { class: 'choices' }, [...byDay].map(([day, slots]) => h('button', {
      type: 'button',
      'aria-pressed': 'false',
      onclick: (e) => {
        press(days, e.currentTarget);
        confirm.replaceChildren();
        times.replaceChildren(...slots.map((slot) => h('button', {
          type: 'button', 'aria-pressed': 'false', onclick: (ev) => pick(slot, ev.currentTarget),
        }, showTime(slot))));
      },
    }, day)));

    function pick(slot, chosen) {
      press(times, chosen);
      confirm.replaceChildren(h('div', { class: 'confirm row' },
        h('p', { class: 'grow' }, h('strong', {}, `${showDay(slot)}, ${showTime(slot)}`), ` with ${doctor.name}`),
        button('Book this slot', async () => {
          search.need = searchForm.elements.need.value; // it may have been edited since the search
          try {
            await api('POST', '/appointments', { doctorId: doctor.id, start: slot, need: search.need });
          } catch (error) {
            if (error.code === 'slot_taken') await load(); // show what is still free
            throw error;
          }
          search = {};
          toast('Appointment booked. We are sending you an email');
          go('appointments');
        })));
    }

    const card = h('article', { class: 'card' },
      h('h2', {}, doctor.name),
      h('p', {}, `${doctor.specialization} · ${doctor.qualification}`),
      h('p', { class: 'muted' }, `${doctor.departmentName} · ${doctor.experienceYears} years of experience`),
      doctor.about && h('p', { class: 'prewrap' }, doctor.about),
      h('h3', {}, 'Free timing'), days, h('h3', {}, 'Time'), times, confirm);
    days.firstElementChild.click();
    return card;
  }

  searchForm = form([
      field('Department', 'departmentId', { options, value: search.departmentId || '' }),
      field('What help do you need?', 'need', { multiline: true, value: search.need || '', maxlength: 1000 }, '(only your doctor sees this)'),
    ], 'Show doctors', async (v) => {
      search = v;
      await load();
      results.scrollIntoView({ behavior: 'smooth' });
    });
  show(
    title('Find the right doctor', 'We show approved doctors in the department who have free slots.'),
    h('div', { class: 'card' }, searchForm),
    results,
  );
}

// ---------- Appointments (patient and doctor) ----------
async function appointments(ctx) {
  const { me, show } = ctx;
  const isDoctor = me.role === 'doctor';
  const rows = await api('GET', '/appointments');
  const now = new Date();
  const isNext = (a) => a.status === 'booked' && new Date(a.start) > now;
  const next = rows.filter(isNext).reverse();
  const earlier = rows.filter((a) => !isNext(a));

  const card = (a, active) => h('article', { class: 'card' },
    h('div', { class: 'row' },
      h('h2', { class: 'grow' }, `${showDay(a.start)}, ${showTime(a.start)}`),
      a.status === 'cancelled' ? badge(`Cancelled by ${a.cancelledBy}`, 'bad') : badge(active ? 'Booked' : 'Past', active ? 'good' : ''),
      active && button('Cancel', async () => {
        if (!window.confirm('Cancel this appointment? The slot becomes free for others.')) return;
        try {
          await api('POST', `/appointments/${a.id}/cancel`);
          toast('Appointment cancelled');
        } finally {
          await appointments(ctx);
        }
      }, 'danger')),
    isDoctor
      ? h('p', {}, `${a.patient.name} · born ${showDate(a.patient.birthDate)} · ${a.patient.phone}`)
      : h('p', {}, `${a.doctor.name} · ${a.doctor.specialization} · ${a.doctor.departmentName}`),
    h('p', { class: 'prewrap' }, h('span', { class: 'muted' }, 'Need: '), a.need));

  show(
    title(isDoctor ? 'Bookings' : 'My appointments'),
    next.length ? next.map((a) => card(a, true)) : empty(isDoctor ? 'No upcoming bookings yet.' : 'No upcoming appointments. Use “Find a doctor” to book one.'),
    earlier.length > 0 && [h('h3', {}, 'Earlier and cancelled'), earlier.map((a) => card(a, false))],
  );
}

// ---------- Doctor ----------
const STATUS = {
  draft: ['Not sent yet', '', 'Save your profile and upload your certificate. It then goes to the admin.'],
  pending: ['Waiting for approval', 'warn', 'The admin is checking your qualification. Patients cannot see you yet.'],
  approved: ['Approved', 'good', 'Patients can find you when you have free timing.'],
  rejected: ['Not approved', 'bad', ''],
};

// draft: what is typed but not saved, kept when the certificate is uploaded.
async function doctorProfile(ctx, draft) {
  const { me, show, setMe } = ctx;
  const d = me.doctor;
  const [label, kind, help] = STATUS[d.status];
  const typed = draft || { ...d, name: me.name, phone: me.phone };
  const update = async (promise, message, keep) => {
    setMe(await promise);
    toast(message);
    await doctorProfile({ ...ctx, me: ctx.current() }, keep);
  };
  const options = await departmentOptions();
  const profileForm = form([
      h('div', { class: 'grid' },
        field('Full name', 'name', { value: typed.name, maxlength: 100 }),
        field('Phone', 'phone', { type: 'tel', value: typed.phone }),
        field('Department', 'departmentId', { options, value: typed.departmentId || '' }),
        field('Specialization', 'specialization', { value: typed.specialization || '', maxlength: 200 }),
        field('Qualification', 'qualification', { value: typed.qualification || '', maxlength: 200 }, '(e.g. MBBS, MD)'),
        field('Years of experience', 'experienceYears', { type: 'number', min: 0, max: 70, value: typed.experienceYears ?? '' })),
      field('About you', 'about', { multiline: true, required: false, maxlength: 1000, value: typed.about || '' }, '(optional, shown to patients)'),
      d.status === 'approved' && h('p', { class: 'muted' }, 'Changing your name, department, specialization, qualification or experience needs a new approval.'),
    ], 'Save profile', (v) => update(
      api('PUT', '/doctor/profile', { ...v, experienceYears: Number(v.experienceYears) }), 'Profile saved',
    ));
  show(
    title('Your profile'),
    h('div', { class: 'note' }, badge(label, kind), h('p', {}, d.status === 'rejected'
      ? `Reason: ${d.rejectReason}. Correct it and save to send it again.` : help)),
    h('div', { class: 'card' }, profileForm),
    h('div', { class: 'card' },
      h('h2', {}, 'Qualification certificate'),
      h('p', { class: 'muted' }, d.hasCertificate ? 'Uploaded. Only the admin can open it. A new file replaces it and needs a new approval.' : 'PDF, JPG or PNG, up to 5 MB. Only the admin can open it.'),
      form([field('File', 'file', { type: 'file', accept: '.pdf,.jpg,.jpeg,.png' })], 'Upload certificate', (v) => {
        if (v.file.size > 5 * 1024 * 1024) throw new Error('The file must be 5 MB or smaller');
        return update(api('PUT', '/doctor/certificate', v.file), 'Certificate uploaded', Object.fromEntries(new FormData(profileForm)));
      })),
  );
}

// draft: timing rows not saved yet, kept when leave changes.
async function doctorTiming(ctx, draft) {
  const { me, show, setMe } = ctx;
  if (me.doctor.status !== 'approved') {
    show(title('Free timing'), empty('You can set your timing after the admin approves your profile.'));
    return;
  }
  const rows = h('div');
  const addRow = (r = { day: 1, from: '10:00', to: '13:00' }) => {
    const row = h('div', { class: 'row inline card' },
      h('select', { 'aria-label': 'Day', value: undefined }, DAYS.map((name, i) => h('option', { value: String(i), selected: i === r.day }, name))),
      h('input', { type: 'time', step: 900, 'aria-label': 'From', value: r.from, required: true }), 'to',
      h('input', { type: 'time', step: 900, 'aria-label': 'To', value: r.to, required: true }),
      button('Remove', () => row.remove(), 'danger'));
    rows.append(row);
  };
  (draft || me.doctor.timing).forEach((r) => addRow(r));
  const readRows = () => [...rows.children].map((row) => {
    const [day, from, to] = row.querySelectorAll('select, input');
    return { day: Number(day.value), from: from.value, to: to.value };
  });

  const setLeave = async (method, date, message) => {
    setMe(await api(method, `/doctor/leave/${date}`));
    toast(message);
    await doctorTiming({ ...ctx, me: ctx.current() }, readRows());
  };
  const leave = me.doctor.leave.filter((d) => d >= today()).sort();

  show(
    title('Free timing', 'Repeats every week. The app cuts it into 15-minute slots.'),
    rows,
    h('div', { class: 'row' },
      button('Add timing', () => addRow(), 'plain'),
      button('Save timing', async () => {
        setMe(await api('PUT', '/doctor/timing', { timing: readRows() }));
        toast('Timing saved');
      })),
    h('h3', {}, 'Leave'),
    h('div', { class: 'card' },
      h('p', { class: 'muted' }, 'Patients cannot book on these days. Bookings you already have stay; cancel them under Bookings.'),
      leave.map((date) => h('div', { class: 'row' }, h('span', { class: 'grow' }, showDate(date)),
        button('Remove', () => setLeave('DELETE', date, 'Leave removed'), 'danger'))),
      form([field('Date', 'date', { type: 'date', min: today() })], 'Mark leave', (v) => setLeave('PUT', v.date, 'Leave marked'))),
  );
}

// ---------- Admin ----------
async function adminDoctors(ctx) {
  const rows = await api('GET', '/admin/doctors');
  const waiting = rows.filter((u) => u.doctor.status === 'pending');
  const others = rows.filter((u) => u.doctor.status !== 'pending');

  const card = (u) => {
    const d = u.doctor;
    const decide = (body, message) => async () => {
      const full = body();
      if (!full) return;
      try {
        await api('POST', `/admin/doctors/${u.id}/decision`, { ...full, revision: d.revision });
        toast(message);
      } finally {
        await adminDoctors(ctx);
      }
    };
    const [label, kind] = STATUS[d.status];
    return h('article', { class: 'card' },
      h('div', { class: 'row' }, h('h2', { class: 'grow' }, u.name), badge(label, kind)),
      h('p', {}, `${d.qualification} · ${d.specialization}`),
      h('p', { class: 'muted' }, `${u.departmentName} · ${d.experienceYears} years · ${u.email} · ${u.phone}`),
      d.rejectReason && h('p', {}, `Reason: ${d.rejectReason}`),
      h('div', { class: 'row' },
        button('Download certificate', async () => {
          const blob = await api('GET', `/admin/doctors/${u.id}/certificate`, undefined, { blob: true });
          const url = URL.createObjectURL(blob);
          const extension = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' }[blob.type];
          h('a', { href: url, download: `certificate-${u.name}.${extension}` }).click();
          setTimeout(() => URL.revokeObjectURL(url), 60_000);
        }, 'plain'),
        d.status === 'pending' && [
          button('Approve', decide(() => ({ approve: true }), `${u.name} approved`)),
          button('Reject', decide(() => {
            const reason = window.prompt('Why? The doctor will see this.');
            return reason?.trim() ? { approve: false, reason } : null;
          }, `${u.name} rejected`), 'danger'),
        ]));
  };
  ctx.show(
    title('Doctors', 'Check the certificate against the profile before approving.'),
    waiting.length ? waiting.map(card) : empty('No doctor is waiting for approval.'),
    others.length > 0 && [h('h3', {}, 'Already checked'), others.map(card)],
  );
}

async function adminDepartments(ctx) {
  const rows = await api('GET', '/departments');
  ctx.show(
    title('Departments', 'Patients and doctors choose from this list.'),
    h('div', { class: 'card' }, form([field('New department', 'name', { maxlength: 60 })], 'Add department', async (v) => {
      await api('POST', '/admin/departments', v);
      toast('Department added');
      await adminDepartments(ctx);
    })),
    h('div', { class: 'card' }, rows.map((d) => h('div', { class: 'row' }, h('span', { class: 'grow' }, d.name),
      button('Remove', async () => {
        await api('DELETE', `/admin/departments/${encodeURIComponent(d.id)}`);
        toast('Department removed');
        await adminDepartments(ctx);
      }, 'danger')))),
  );
}

async function adminUsers(ctx) {
  const rows = await api('GET', '/admin/users');
  ctx.show(
    title('Users', 'A turned-off user cannot use the app, and patients cannot find a turned-off doctor.'),
    h('div', { class: 'card' }, rows.map((u) => h('div', { class: 'row' },
      h('span', { class: 'grow' }, u.name || u.email, u.name && h('span', { class: 'muted' }, ` ${u.email}`)),
      badge(u.role), u.disabled && badge('Turned off', 'bad'),
      u.id !== ctx.me.id && button(u.disabled ? 'Turn on' : 'Turn off', async () => {
        await api('PUT', `/admin/users/${u.id}/disabled`, { disabled: !u.disabled });
        await adminUsers(ctx);
      }, u.disabled ? 'plain' : 'danger')))),
  );
}

export const PAGES = {
  patient: { find: ['Find a doctor', findDoctor], appointments: ['My appointments', appointments], details: ['My details', patientDetails] },
  doctor: { bookings: ['Bookings', appointments], timing: ['Free timing', doctorTiming], profile: ['Profile', doctorProfile] },
  admin: { doctors: ['Doctors', adminDoctors], departments: ['Departments', adminDepartments], users: ['Users', adminUsers] },
};
