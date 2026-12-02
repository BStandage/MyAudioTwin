// www.myaudiotwin.app -> myaudiotwin.app. Kept as its own tiny Worker so the main site's
// static files are still served without invoking a Worker. One host matters: a visitor's
// saved profile lives in that host's browser storage.
export default {
  fetch(request) {
    const url = new URL(request.url);
    url.hostname = 'myaudiotwin.app';
    url.protocol = 'https:';
    return Response.redirect(url.toString(), 301);
  },
};
