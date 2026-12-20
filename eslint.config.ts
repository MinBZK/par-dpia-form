import pluginVue from 'eslint-plugin-vue'
import { defineConfigWithVueTs, vueTsConfigs } from '@vue/eslint-config-typescript'
import skipFormatting from '@vue/eslint-config-prettier/skip-formatting'

// To allow more languages other than `ts` in `.vue` files, uncomment the following lines:
// import { configureVueProject } from '@vue/eslint-config-typescript'
// configureVueProject({ scriptLangs: ['ts', 'tsx'] })
// More info at https://github.com/vuejs/eslint-config-typescript/#advanced-setup

export default defineConfigWithVueTs(
  {
    name: 'app/files-to-lint',
    files: ['**/*.{ts,mts,tsx,vue}'],
  },

  {
    name: 'app/files-to-ignore',
    ignores: ['**/dist/**', '**/dist-ssr/**', '**/coverage/**', '.claude/worktrees/**'],
  },

  pluginVue.configs['flat/essential'],
  vueTsConfigs.recommended,

  {
    name: 'app/nldd-web-components',
    rules: {
      // `slot` on an nldd-* element, or on any element directly inside one, is the
      // native shadow-DOM slot, not Vue 2 slot syntax. The rule's autofix would
      // rewrite it to v-slot and break it.
      'vue/no-deprecated-slot-attribute': ['error', { ignore: ['/^nldd-/'], ignoreParents: ['/^nldd-/'] }],
    },
  },

  {
    name: 'app/core-component-names',
    rules: {
      // Exported by @overheid-assessment/core and only used in compiled SFC
      // templates, where <Form> cannot collide with the native <form>.
      'vue/multi-word-component-names': ['error', { ignores: ['Form', 'Results'] }],
    },
  },

  skipFormatting,
)
