import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const projectRoot = resolve(import.meta.dirname, '..');
const sourceConfigPath = resolve(projectRoot, 'wrangler.jsonc');
// Keep the generated config beside the source config so relative paths such as
// `main` and `assets.directory` continue to resolve from the project root.
const generatedConfigPath = resolve(projectRoot, '.wrangler-deploy.jsonc');

const requiredValues = [
  ['CLOUDFLARE_ACCOUNT_ID', process.env.CLOUDFLARE_ACCOUNT_ID],
  ['D1_DATABASE_ID', process.env.D1_DATABASE_ID],
  ['TEAM_DOMAIN', process.env.TEAM_DOMAIN],
  ['POLICY_AUD', process.env.POLICY_AUD],
];

const missing = requiredValues
  .filter(([, value]) => !value?.trim())
  .map(([name]) => name);

if (missing.length > 0) {
  console.error(`Missing deployment configuration: ${missing.join(', ')}`);
  console.error('Set these as private environment variables before running npm run deploy.');
  process.exit(1);
}

const config = JSON.parse(readFileSync(sourceConfigPath, 'utf8'));
config.account_id = process.env.CLOUDFLARE_ACCOUNT_ID;
config.vars = {
  ...config.vars,
  TEAM_DOMAIN: process.env.TEAM_DOMAIN,
  POLICY_AUD: process.env.POLICY_AUD,
};

if (!Array.isArray(config.d1_databases) || config.d1_databases.length === 0) {
  console.error('wrangler.jsonc must define at least one D1 database.');
  process.exit(1);
}

config.d1_databases[0].database_id = process.env.D1_DATABASE_ID;

writeFileSync(generatedConfigPath, `${JSON.stringify(config, null, 2)}\n`);

const cliPath = resolve(projectRoot, 'node_modules', '.bin', 'vinext-cloudflare');
const deployArgs = process.argv.slice(2);
// Vinext rejects --config and --name for typed configs. Apply these overrides
// to the Worker at build time, then let Vinext publish that prebuilt output.
function takeOption(option) {
  const index = deployArgs.findIndex((arg) => arg === option || arg.startsWith(`${option}=`));
  if (index < 0) return;
  const flag = deployArgs[index];
  const value = flag === option ? deployArgs[index + 1] : flag.slice(option.length + 1);
  if (!value || value.startsWith('-')) throw new Error(`Missing value for ${option}`);
  deployArgs.splice(index, flag === option ? 2 : 1);
  return value;
}
const configPath = resolve(projectRoot, takeOption('--config') ?? generatedConfigPath);
const workerName = takeOption('--name');

const result = spawnSync(cliPath, ['deploy', ...deployArgs], {
  cwd: projectRoot,
  env: {
    ...process.env,
    CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH: configPath,
    STABLE_EARN_DEPLOY_WORKER_NAME: workerName,
  },
  stdio: 'inherit',
});

if (result.error) {
  console.error(`Unable to start deployment: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 1);
