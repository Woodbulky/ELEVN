import os from 'node:os';

/**
 * Returns the current user's home directory.
 *
 * `os.homedir` is looked up indirectly on purpose. During `next build`, the file tracer
 * (@vercel/nft) statically evaluates expressions such as
 * `path.join(os.homedir(), 'AppData', 'Local')` and then scans that folder for assets.
 * On Windows that scan hits the protected `AppData\Local\Application Data` junction and fails
 * with EPERM, which breaks the production build. Behaviour at runtime is unchanged.
 */
export function userHomeDir(): string {
  const homedirKey = ['home', 'dir'].join('') as 'homedir';
  return String(os[homedirKey]());
}
