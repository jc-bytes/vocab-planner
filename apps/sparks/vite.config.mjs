import { defineConfig, loadEnv } from 'vite';
import { resolve } from 'node:path';
import {
  PRODUCTION_SUPABASE_URL,
  isPrivilegedSupabaseKey,
  isValidSupabaseConfig
} from './config/supabase-config.js';

export function validateSupabaseBuildConfig({ command, mode, env }) {
  const url = env.VITE_SUPABASE_URL || '';
  const publishableKey = env.VITE_SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY || '';
  const allowMissing = env.ALLOW_MISSING_SUPABASE_CONFIG === '1';
  const allowProductionInDev = env.ALLOW_PRODUCTION_SUPABASE_IN_DEV === '1';

  if (isPrivilegedSupabaseKey(publishableKey)) {
    throw new Error('Refusing to expose a Supabase secret or service_role key in the browser build.');
  }

  if (command === 'build' && !allowMissing && !isValidSupabaseConfig({ url, publishableKey })) {
    throw new Error('Missing Supabase build config. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.');
  }

  if (url === PRODUCTION_SUPABASE_URL && mode !== 'production' && !allowProductionInDev) {
    throw new Error('Refusing to use the production Supabase project outside production mode.');
  }
}

export default defineConfig(({ command, mode }) => {
  const env = {
    ...process.env,
    ...loadEnv(mode, process.cwd(), '')
  };

  validateSupabaseBuildConfig({ command, mode, env });

  return {
    plugins: [{
      name: 'independent-loading-shells',
      transformIndexHtml: {
        order: 'post',
        handler(html, context) {
          if (!context.bundle) return;
          const source = { 'teacher.html': 'js/teacherEarlyShell.js', 'student.html': 'js/studentEarlyShell.js' }[context.filename.split('/').at(-1)];
          if (!source) return;
          const entry = Object.values(context.bundle).find(chunk => chunk.type === 'chunk'
            && chunk.facadeModuleId === resolve(__dirname, source));
          if (!entry) throw new Error(`The independent loading shell is missing: ${source}`);
          return [{ tag: 'script', attrs: { type: 'module', src: `./${entry.fileName}` }, injectTo: 'head-prepend' }];
        }
      }
    }],
    appType: 'mpa',
    base: './',
    publicDir: false,
    server: {
      headers: {
        'Access-Control-Allow-Origin': '*'
      }
    },
    preview: {
      headers: {
        'Access-Control-Allow-Origin': '*'
      }
    },
    build: {
      outDir: 'dist-desktop',
      emptyOutDir: true,
      manifest: true,
      // Compress shared startup code without moving required code outside the budget.
      minify: 'terser',
      terserOptions: { compress: { passes: 2 } },
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'index.html'),
          ...Object.fromEntries(['', '6a/', '6b/', '6c/', '6a/this-is-mine/', '6b/this-is-mine/', '6c/this-is-mine/', 'teachers/'].map(route => ['ornaments-' + route, resolve(__dirname, 'view-models', route, 'index.html')])),
          ornamentResults: resolve(__dirname, 'view-results/index.html'),
          student: resolve(__dirname, 'student.html'),
          studentPreview: resolve(__dirname, 'student-preview.html'),
          teacher: resolve(__dirname, 'teacher.html'),
          studentEarlyShell: resolve(__dirname, 'js/studentEarlyShell.js'),
          teacherEarlyShell: resolve(__dirname, 'js/teacherEarlyShell.js')
        },
        output: {
          // Keep shared helpers out of feature chunks so they do not pull the
          // entire feature into another entry point.
          manualChunks(id) {
            if (id.includes('vite/preload-helper')) return 'preload-helper';
            if (id.endsWith('/js/randomUtils.js')) return 'random-utils';
            if (id.includes('node_modules/@supabase')) return 'supabase-vendor';
            if (id.includes('node_modules/chart.js')) return 'teacher-charts';
            if (id.includes('node_modules/focus-trap') || id.includes('node_modules/tabbable') || id.endsWith('/js/main.js') || id.endsWith('/js/notifications.js')) return 'app-shared';
            if (id.endsWith('/js/student/persistence/studentStorage.js') || id.endsWith('/js/services/syncQueuePolicy.js')) return 'student-storage-policy';
            if (id.includes('node_modules/idb/')) return 'student-idb';
            if (id.endsWith('/js/db.js')) return 'student-storage';
            if (id.endsWith('/js/quizMaker.js')) return 'teacher-quiz-maker';
          }
        }
      }
    },
    define: {
      __APP_VERSION__: JSON.stringify(env.npm_package_version || '0.1.0'),
      'process.env.IS_PREACT': JSON.stringify('false'),
      'process.env.NODE_ENV': JSON.stringify(mode === 'production' ? 'production' : 'development')
    }
  };
});
