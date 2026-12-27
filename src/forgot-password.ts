// Forgotten password: erases Ava's password and closes all sessions. Run it where her data is, for example on
// Kubernetes: kubectl -n <namespace> exec deploy/hive -- node src/forgot-password.ts
// Then open Ava: she asks for a new password, with the first sign-in code written in her logs.
import { forgetPassword } from './core/auth.ts';
import { db } from './core/db.ts';

forgetPassword();
db().close();
console.log('Password deleted, sessions closed. Open Ava: the first sign-in code will be written in the server logs.');
