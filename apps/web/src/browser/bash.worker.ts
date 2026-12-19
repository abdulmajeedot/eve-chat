import { Bash } from "just-bash/browser";
import { type Files, HOME, type Result } from "./sandbox";

// A pretend shell with a pretend disk, in a thread of its own. It has no network and no real files.
onmessage = async ({ data }: MessageEvent<{ command: string; files: Files }>) => {
  let result: Result;
  try {
    const bash = new Bash({ cwd: HOME, files: Object.fromEntries(Object.entries(data.files).map(([name, text]) => [`${HOME}/${name}`, text])) });
    await bash.exec(`mkdir -p ${HOME}`);
    const { stdout, stderr, exitCode } = await bash.exec(data.command, { cwd: HOME });
    const files: Files = {};
    for (const path of bash.fs.getAllPaths()) {
      if (path.startsWith(`${HOME}/`) && (await bash.fs.stat(path)).isFile) files[path.slice(HOME.length + 1)] = await bash.fs.readFile(path);
    }
    result = { stdout, stderr, exitCode, files };
  } catch (error) {
    result = { stdout: "", stderr: error instanceof Error ? error.message : String(error), exitCode: 1, files: data.files };
  }
  postMessage(result);
};
