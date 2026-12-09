export const PROTECTED_BRANCHES = ['main', 'test'];

export const BRANCH_NAME_RULES = [
   /^mm-(?:fe|be|ci)-[a-z0-9]+(?:-[a-z0-9]+)*$/,
   /^mm-[a-z]+-[0-9]+(?:-[a-z0-9]+)*$/,
];

export const PUBLISH_ONLY_REPOSITORIES = [/MarkDisaster\/mmwmp(?:\.git)?$/i];

export const SECRET_FILE_NAMES = [
   /^\.env(?:\..+)?$/,
   /^\.dev\.vars(?:\..+)?$/,
   /\.(?:pem|key|p12|pfx|jks|keystore)$/,
   /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?$/,
   /^\.(?:netrc|pgpass|git-credentials)$/,
   /^credentials\.json$/,
];

export const SECRET_FILE_EXCEPTIONS = [/^\.env\.example$/];

export const SECRET_HOME_PATHS = [
   '.ssh',
   '.aws',
   '.gnupg',
   '.kube',
   '.config/gh',
   '.config/gcloud',
   '.config/.wrangler',
   '.wrangler',
   '.railway',
   '.local/share/com.vercel.cli',
   'Library/Application Support/com.vercel.cli',
   '.docker/config.json',
   '.npmrc',
   '.claude/.credentials.json',
];

export const SECRET_ENV_NAME =
   /(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|CREDENTIALS?|DSN|DATABASE_URL|REDIS_URL)(?:_[A-Z0-9]+)?$/i;

export const PROVIDER_CLIS = {
   wrangler: {
      allowed: [['dev'], ['types'], ['pages', 'dev'], ['pages', 'functions'], ['docs']],
      reason: 'Cloudflare (Pages, R2, secrets)',
   },
   vercel: { allowed: [['dev'], ['build']], reason: 'Vercel (deploy, production variables)' },
   railway: { allowed: [], reason: 'Railway (API deploy, production variables)' },
   'sentry-cli': { allowed: [], reason: 'Sentry (releases, source maps)' },
   neonctl: { allowed: [], reason: 'Neon (staging and production Postgres)' },
};

export const HARMLESS_CLI_OPTIONS = ['--version', '-v', '-V', 'version', '--help', '-h', 'help'];

export const PACKAGE_BINARIES = { '@sentry/cli': 'sentry-cli', neon: 'neonctl' };

export const DATABASE_URL_VARIABLES = ['DATABASE_URL', 'DATABASE_URL_UNPOOLED'];
export const LOCAL_DATABASE_HOSTS = ['localhost', '127.0.0.1', '::1', '[::1]'];

export const DATABASE_SCRIPTS = ['seed'];
export const DATABASE_SCRIPT_FILES = [/(?:^|\/)prisma\/seed\.[cm]?[jt]s$/];
