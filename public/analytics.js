// Google Tag Manager loader. Kept in its own file because the site's Content-Security-Policy
// blocks inline scripts. Only anonymous funnel events are pushed (see track() in app.js):
// never names, contacts or card contents.
window.dataLayer = window.dataLayer || [];
window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
{
  const s = document.createElement('script');
  s.async = true;
  s.src = 'https://www.googletagmanager.com/gtm.js?id=GTM-PX9RKDH8';
  document.head.append(s);
}
