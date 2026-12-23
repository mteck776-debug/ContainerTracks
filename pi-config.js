/* Pi data server. Leave url empty to keep everything on Firebase.
   Once the Cloudflare Tunnel is up, set url to its address and list the collections that should move (see server/api/README.md).
   Phase 1 = the two private areas:  routes: ['invoices', 'sitestats', 'allotrac', 'cleanaway', 'nausButtons', 'nausSites', 'nausRequests', 'bays', 'containers', 'prefixes', 'materials', 'trucks', 'history', 'settings', 'loads', 'crsSheets']  */
window.PI_CONFIG = { url: 'https://api.mrflife.com', routes: ['invoices', 'sitestats', 'allotrac', 'cleanaway', 'nausButtons', 'nausSites', 'nausRequests', 'bays', 'containers', 'prefixes', 'materials', 'trucks', 'history', 'settings', 'loads', 'crsSheets', 'siteItems'] };
