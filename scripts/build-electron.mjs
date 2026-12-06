import esbuild from 'esbuild';
import path from 'node:path';
import { spawn } from 'node:child_process';

const isWatch = process.argv.includes('--watch');

const sharedConfig = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
};

const mainOptions = {
  ...sharedConfig,
  entryPoints: [path.resolve('electron/main.ts')],
  outfile: path.resolve('dist-electron/main.cjs'),
  format: 'cjs',
};

const preloadOptions = {
  ...sharedConfig,
  entryPoints: [path.resolve('electron/preload.ts')],
  outfile: path.resolve('dist-electron/preload.cjs'),
  format: 'cjs',
};

if (!isWatch) {
  await Promise.all([esbuild.build(mainOptions), esbuild.build(preloadOptions)]);
  console.log('[Star_Modmanager] Electron main & preload built.');
} else {
  let electronProcess = null;

  const restartElectron = () => {
    if (electronProcess) {
      electronProcess.kill();
      electronProcess = null;
    }
    const electronBin = path.resolve(
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'electron.cmd' : 'electron'
    );
    electronProcess = spawn(electronBin, ['.'], {
      stdio: 'inherit',
      env: { ...process.env, VITE_DEV_SERVER_URL: 'http://localhost:5173' },
      shell: process.platform === 'win32',
    });
  };

  const mainCtx = await esbuild.context({
    ...mainOptions,
    plugins: [
      {
        name: 'restart-electron',
        setup(build) {
          build.onEnd((result) => {
            if (result.errors.length === 0) {
              restartElectron();
            }
          });
        },
      },
    ],
  });
  const preloadCtx = await esbuild.context(preloadOptions);

  await preloadCtx.rebuild();
  await Promise.all([preloadCtx.watch(), mainCtx.watch()]);
}
