// Writes <outDir>/version.json describing this build (read by the panel's "Deploy & updates" page).
//
//   node deploy/build-info.mjs dist            # after `npm run build`
//
// Used by deploy/horeki (server) and .github/workflows/deploy.yml (CI). Safe to run outside git.
import { execSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const outDir = process.argv[2] || "dist";
const cwd = process.argv[3] || process.cwd();
const env = process.env;

const git = (args) => {
  try {
    return execSync(`git ${args}`, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
};

let repo = git("remote get-url origin").replace(/:\/\/[^/@]+@/, "://"); // strip embedded tokens
if (repo.startsWith("git@github.com:")) repo = "https://github.com/" + repo.slice("git@github.com:".length);
repo = repo.replace(/\.git$/, "");

const info = {
  version: git("describe --tags --always") || "unknown",
  commit: git("rev-parse HEAD") || "unknown",
  branch: git("rev-parse --abbrev-ref HEAD") || "unknown",
  built: new Date().toISOString(),
  repo,
};

// GitHub Actions overrides (shallow checkout has no tags / remote)
if (env.GITHUB_SHA) {
  info.commit = env.GITHUB_SHA;
  info.version = env.GITHUB_SHA.slice(0, 7);
}
if (env.GITHUB_REF_NAME) info.branch = env.GITHUB_REF_NAME;
if (env.GITHUB_REPOSITORY) info.repo = `${env.GITHUB_SERVER_URL || "https://github.com"}/${env.GITHUB_REPOSITORY}`;

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "version.json"), JSON.stringify(info, null, 2) + "\n");
console.log(`version.json  →  ${info.version}  (${info.commit.slice(0, 7)})  ${info.branch}`);
