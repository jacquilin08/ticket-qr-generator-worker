import { spawnSync } from 'node:child_process';

/**
 * Checks whether the Docker CLI and daemon are available in the current environment.
 * Integration tests use this to skip honestly rather than claiming false passes.
 */
export function isDockerAvailable(): boolean {
  const result = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
    stdio: 'ignore',
    timeout: 5000,
  });
  return result.status === 0;
}
