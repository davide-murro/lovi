export const environment = {
  production: false,

  enableServiceWorker: false,
  apiUrl: 'https://localhost:7203/api',

  cookieRefreshTokenEveryMilliseconds: 60_000,  // 60 seconds
  cookieMaxAgeSeconds: 1_800,                   // 30 minutes
  cookieSameSite: 'Strict',

  googleClientId: 'YOUR_GOOGLE_CLIENT_ID',
  spotifyClientId: 'YOUR_SPOTIFY_CLIENT_ID',
  //facebookAppId: 'YOUR_FACEBOOK_APP_ID',
  //instagramClientId: 'YOUR_INSTAGRAM_CLIENT_ID',

  locales: [
    { code: 'en-US', label: 'English', iconPath: 'locale-icons/gb.svg' },
    { code: 'it-IT', label: 'Italiano', iconPath: 'locale-icons/it.svg' },
    { code: 'fi-FI', label: 'Suomi', iconPath: 'locale-icons/fi.svg' },
  ],
};
