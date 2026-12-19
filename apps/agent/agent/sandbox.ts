import { defineSandbox } from "eve/sandbox";
import { JustBashSandbox } from "eve/sandbox/just-bash";

// A shell written in JavaScript with its own virtual files: it can't see this machine's files or start
// its programs. Its curl could still reach the internet and this machine's own servers (the gateway,
// the local models), so it is switched off; web_fetch checks addresses and stays the way out.
export const environment = JustBashSandbox.environment({
  experimental: {
    customCommands: [
      {
        name: "curl",
        async execute() {
          return { exitCode: 6, stdout: "", stderr: "curl: this sandbox has no network. Use the web_fetch tool.\n" };
        },
      },
    ],
  },
});

export default defineSandbox(() => environment.open());
