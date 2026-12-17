import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const jreHome = path.join(PROJECT_ROOT, 'scratch', 'jdk25', 'jdk-25.0.5.1+2-jre');
const jreBin = path.join(jreHome, 'bin');
const firebaseCliJs = path.join(PROJECT_ROOT, 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js');

const env = {
  ...process.env,
  JAVA_HOME: jreHome,
  PATH: `${jreBin};${process.env.PATH || ''}`,
};

const child = spawn(
  process.execPath,
  [
    firebaseCliJs,
    'emulators:exec',
    '--project',
    'demo-on-lab-security-test',
    '--only',
    'firestore',
    'node tests/firestore.security.test.mjs',
  ],
  {
    cwd: PROJECT_ROOT,
    env,
    stdio: 'inherit',
  }
);

child.on('exit', (code) => {
  process.exit(code ?? 1);
});
