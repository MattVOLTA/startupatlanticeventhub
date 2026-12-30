// Build in isolation without a developer's .env or service credentials.
import config from '../vite.config';
export default { ...config, envDir: '/dev/null' };
