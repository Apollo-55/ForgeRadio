// Erzeugt einen Passwort-Hash für RADIO_PASSWORD_HASH.
// Aufruf: docker compose run --rm foundry-radio node server/src/hash-password.js
import { createInterface } from "node:readline";
import { hashPassword } from "./auth.js";

const arg = process.argv[2];
if (arg) {
  console.log(hashPassword(arg));
} else {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl.stdoutMuted = true;
  rl._writeToOutput = (s) => { if (!rl.stdoutMuted) rl.output.write(s); };
  process.stdout.write("Passwort: ");
  rl.question("", (pw) => {
    rl.close();
    process.stdout.write("\n\nRADIO_PASSWORD_HASH (in docker-compose.yml eintragen, $ als $$ schreiben):\n");
    console.log(hashPassword(pw).replaceAll("$", "$$$$"));
  });
}
