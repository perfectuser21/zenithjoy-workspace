// Required Darwin coverage for the generic host, ADB and process boundaries.
export const PHONE_DARWIN_SUITES=Object.freeze([
 'managed-adb-client.test.mjs','adb-existing-route.test.mjs',
 'native-operation-coverage.test.mjs','search-entry-deadline.test.mjs',
 'central-device-lease.test.mjs','phone-lock-lifecycle.test.mjs',
]);
export const isPhoneDarwinTest=path=>PHONE_DARWIN_SUITES.includes(path.split('/').at(-1));
