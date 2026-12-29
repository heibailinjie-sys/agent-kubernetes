import { uuidPattern } from "./history";
import type { Role } from "./core";
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { join, delimiter, extname, isAbsolute } from "node:path";
import { promisify, stripVTControlCharacters } from "node:util";

export function agentEnv() {
  const env = { ...process.env };
  for (const key in env)
    if (
      /^(?:ELECTRON_RUN_AS_NODE|BRIDGE_GITHUB_TOKEN|GITHUB_TOKEN|GH_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|NODE_OPTIONS)$/i.test(
        key,
      )
    )
      delete env[key];
  return env;
}
async function locate(names: string[], path: string) {
  for (const component of path.split(delimiter)) {
    const dir = component.replace(/^"(.*)"$/, "$1");
    if (!isAbsolute(dir)) continue;
    for (const name of names) {
      const file = join(dir, name);
      if ((await stat(file).catch(() => undefined))?.isFile()) return file;
    }
  }
  throw Error(
    "PATH 中未找到 " +
      names[0].replace(/\.exe$/, "") +
      "，请检查安装和 PATH，修改环境变量后重启应用",
  );
}
export function sessionArgs(role: Role, resume?: string) {
  if (resume !== undefined && (role === "review" || !uuidPattern.test(resume)))
    throw Error("续做会话编号无效");
  return role === "worker" || role === "manual"
    ? [
        "--dangerously-skip-permissions",
        ...(resume ? ["--sessions", resume] : []),
      ]
    : [];
}
export async function command(
  file: string,
  purpose: Role | "version",
  windows = process.platform === "win32",
  resume?: string,
) {
  const args =
    purpose === "version"
      ? ["--version"]
      : windows || resume
        ? sessionArgs(purpose, resume)
        : [];
  if (!windows || extname(file).toLowerCase() === ".exe") return { file, args };
  switch (extname(file).toLowerCase()) {
    case ".ps1":
      return {
        file: await locate(["pwsh.exe"], process.env.PATH || ""),
        args: ["-NoLogo", "-NoProfile", "-File", file, ...args],
      };
    case ".cmd":
    case ".bat":
      if (/[%"\r\n]/.test(file)) throw Error("启动路径包含特殊字符");
      return {
        file: process.env.ComSpec || "cmd.exe",
        args:
          '/d /v:off /s /c ""' +
          file +
          '"' +
          (args.length ? " " + args.join(" ") : "") +
          '"',
      };
    default:
      throw Error("不支持的 CodeAgent 入口");
  }
}

export function parseVersion(output: string) {
  const match = stripVTControlCharacters(output).match(
    /(?<![\w.])v?(\d+\.(?:\d{4}\.\d+\.\d+|\d+\.\d+))\b(?!\.\d)/i,
  );
  if (!match)
    throw Error("CodeAgent 未返回有效版本号（如 1.2616.02 或 1.2615.02.05）");
  return match[1];
}
async function detect(path: string) {
  const entry = await locate(
    process.platform === "win32"
      ? ["codeagent.exe", "codeagent.cmd", "codeagent.bat", "codeagent.ps1"]
      : ["codeagent"],
    path,
  );
  const cmd = await command(entry, "version");
  const { stdout, stderr } = await promisify(execFile)(
    cmd.file,
    typeof cmd.args === "string" ? [cmd.args] : cmd.args,
    {
      windowsVerbatimArguments: typeof cmd.args === "string",
      windowsHide: true,
      timeout: 10000,
      maxBuffer: 65536,
      env: agentEnv(),
      encoding: "utf8",
    },
  ).catch((e) => {
    throw Error(
      e.killed
        ? "CodeAgent 版本检测超时"
        : "无法运行 codeagent --version，请检查 PATH 和执行权限",
    );
  });
  return { entry, version: parseVersion(stdout + "\n" + stderr) };
}
export function installation(path = process.env.PATH || "") {
  let check: ReturnType<typeof detect> | undefined;
  let failed = false;
  return (retry = false) => {
    if (!check || (retry && failed)) {
      failed = false;
      check = detect(path).catch((e) => {
        failed = true;
        throw e;
      });
    }
    return check;
  };
}
