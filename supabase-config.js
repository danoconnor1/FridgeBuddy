// Fill in from each Supabase project's API settings. These two values are public by design:
// access is controlled by the rules in supabase/schema.sql. Never put a service_role or
// secret key here. While a project's values are empty, sync is switched off.
(function () {
    const PROJECTS = {
        dev: { // fridgebuddy-dev, used on localhost
            url: 'https://rrsxvunvwmniansciylo.supabase.co',
            anonKey: 'sb_publishable_BSVFOXOP9qUuE4vrr-TV7A_-lPrXLlj'
        },
        prod: { // fridgebuddy-prod, used everywhere else
            url: 'https://pqohivjzyypmsziogiqc.supabase.co',
            anonKey: 'sb_publishable_mA5NDwsqBwTzlNwAT1kBdA_srKXdlQz'
        }
    };
    const isLocal = ['localhost', '127.0.0.1'].includes(window.location.hostname);
    window.FB_SUPABASE = isLocal ? PROJECTS.dev : PROJECTS.prod;
})();
