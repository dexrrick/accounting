import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import { resolveBuildMetadata } from './scripts/buildMetadata.js'
import { officialSourceProxyPlugin } from './scripts/viteOfficialSourceProxyPlugin.mjs'

const buildMetadata = resolveBuildMetadata({ repositoryRoot: fileURLToPath(new URL('.', import.meta.url)) })

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    officialSourceProxyPlugin()
  ],
  define: {
    __APP_GIT_COMMIT__: JSON.stringify(buildMetadata.gitCommit),
    __APP_GIT_COMMIT_SHORT__: JSON.stringify(buildMetadata.gitCommitShort),
    __APP_BUILD_TIME__: JSON.stringify(buildMetadata.buildTime)
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/ },
            {
              // Group startup dependencies without promoting query-only code into the entry graph.
              name: 'workspace-core',
              test: /[\\/]src[\\/](?:classification|engine|retrieval|services|standards|types|utils|verification)[\\/]/,
              tags: ['$initial']
            }
          ]
        }
      }
    }
  }
})
