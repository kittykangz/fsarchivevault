// Shared loader for topbar.html, sidebar.html, auth.html and footer.html.
//   const assets = await SitePartials.load();         fetch all four, insert in order
//   await SitePartials.ready(assets);                 wait for their files and the fonts
//   SitePartials.dismissLoader();                     fade out #page-loader
// Pages in a subfolder pass the path to the site root: SitePartials.load('../')
(function () {
  const PARTIALS = ['topbar', 'sidebar', 'auth', 'footer'];   // insert order matters
  const FONTS = ['300 1em "DM Sans"', '400 1em "DM Sans"', '500 1em "DM Sans"',
    '400 1em "DM Mono"', '500 1em "DM Mono"', '1em "tabler-icons"'];

  // resolves when an element has loaded (or failed)
  const settled = node => new Promise(done => {
    node.addEventListener('load', done, { once: true });
    node.addEventListener('error', done, { once: true });
  });

  // scripts added via innerHTML don't run, so re-create them; returns one promise per external script
  function executeScripts(container) {
    const pending = [];
    container.querySelectorAll('script').forEach(old => {
      const script = document.createElement('script');
      if (old.src) {
        script.src = old.src;
        script.async = false;          // external scripts run in the order they were added
        pending.push(settled(script));
      } else {
        script.textContent = old.textContent;
      }
      document.body.appendChild(script);
      old.remove();
    });
    return pending;
  }

  // the sidebar uses root-absolute links, which need the site's own folder in front
  function rewriteSidebarLinks(container, sidebarUrl) {
    const siteRoot = new URL('.', sidebarUrl);
    container.querySelectorAll('a[href^="/"]').forEach(a => {
      a.setAttribute('href', new URL(a.getAttribute('href').slice(1), siteRoot).pathname);
    });
  }

  async function fetchPartial(url) {
    const res = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(url + ' ' + res.status);
    return { html: await res.text(), url: res.url };
  }

  // never rejects: a partial that fails is logged and skipped, so the page still loads
  async function load(base = '') {
    const requests = PARTIALS.map(name => {
      const request = fetchPartial(base + name + '.html');
      request.catch(() => {});         // reported below
      return request;
    });
    const assets = [];
    for (let i = 0; i < PARTIALS.length; i++) {
      const name = PARTIALS[i];
      try {
        const part = await requests[i];
        const container = document.getElementById(name + '-container');
        container.innerHTML = part.html;
        if (name === 'sidebar') rewriteSidebarLinks(container, part.url);
        container.querySelectorAll('link[rel="stylesheet"]').forEach(link => assets.push(settled(link)));
        container.querySelectorAll('img:not([loading="lazy"])').forEach(img => {
          if (img.getAttribute('src') && !img.complete) assets.push(settled(img));
        });
        assets.push(...executeScripts(container));
      } catch (e) {
        console.error('Failed to load ' + name + '.html:', e);
      }
    }
    return assets;
  }

  // waits for the given promises, then the fonts; gives up after `limit` ms
  async function ready(pending = [], limit = 4000) {
    const wait = async () => {
      await Promise.allSettled(pending);
      document.body.offsetHeight;      // lay out new text so any fonts it needs start loading
      await Promise.allSettled(FONTS.map(font => document.fonts.load(font)));
      await document.fonts.ready;
    };
    await Promise.race([wait(), new Promise(done => setTimeout(done, limit))]);
  }

  function dismissLoader(delay = 450) {
    setTimeout(() => {
      const loader = document.getElementById('page-loader');
      if (!loader) return;
      loader.classList.add('dismissing');
      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        loader.remove();
        setTimeout(() => {
          document.body.classList.remove('loading');
          document.documentElement.classList.remove('loading');
        }, 100);
      };
      loader.addEventListener('transitionend', cleanup, { once: true });
      setTimeout(cleanup, 5000);       // in case transitionend doesn't fire
    }, delay);
  }

  window.SitePartials = { load, ready, dismissLoader };
})();
