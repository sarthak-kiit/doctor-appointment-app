import { api, endSession, signedIn, takeNotice } from './session.js';
import { PAGES } from './pages.js';
import { signInPage } from './signin.js';
import { empty, h, toast } from './ui.js';

const header = document.getElementById('header');
const main = document.getElementById('main');
let me = null;
let visit = 0;

const go = (page) => {
  if (window.location.hash === `#${page}`) render();
  else window.location.hash = page;
};

const leave = () => endSession();

async function render() {
  visit += 1;
  const current = visit;
  // A slow page must not overwrite the one the user has moved on to.
  const show = (...content) => {
    if (current === visit) main.replaceChildren(...content.flat(Infinity).filter(Boolean));
  };

  if (!signedIn()) {
    main.className = 'narrow';
    signInPage(show, render);
    const notice = takeNotice();
    if (notice) toast(notice, true);
    return;
  }
  main.className = '';
  try {
    // Fetched each time, because the admin may have approved a doctor meanwhile.
    const latest = await api('GET', '/me');
    if (current !== visit) return;
    me = latest;
    const pages = PAGES[me.role];
    const start = me.role === 'doctor' && me.doctor.status !== 'approved' ? 'profile' : Object.keys(pages)[0];
    const wanted = window.location.hash.slice(1);
    const page = Object.hasOwn(pages, wanted) ? wanted : start;

    document.body.dataset.role = me.role;
    header.replaceChildren(h('div', { class: 'bar' },
      h('span', { class: 'brand' }, 'Right Doctor'),
      h('span', { class: 'who' }, `${me.email} (${me.role})`),
      h('button', { type: 'button', class: 'link', onclick: leave }, 'Sign out'),
      h('nav', { 'aria-label': 'Main' }, Object.entries(pages).map(([id, [label]]) => h('a', {
        href: `#${id}`, 'aria-current': id === page && 'page',
      }, label)))));
    await pages[page][1]({
      me, show, go, setMe: (value) => { me = value; }, current: () => me,
    });
    // After changing page, move keyboard and screen-reader users to the new heading.
    const heading = main.querySelector('h1');
    if (current === visit && current > 1 && heading) {
      heading.tabIndex = -1;
      heading.focus();
    }
  } catch (error) {
    if (!signedIn()) return; // the page is already reloading
    toast(error.message, true);
    show(empty(error.message), h('button', { type: 'button', class: 'plain', onclick: leave }, 'Sign out'));
  }
}

window.addEventListener('hashchange', render);
render();
