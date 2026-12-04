
// Test-only module hooks: transpile .ts/.tsx on the fly with the project's
// TypeScript, and alias react-native to react-native-web so components can be
// rendered to static markup under Node. No runtime or bundler impact.
import { createRequire, registerHooks } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const ALIASES = { 'react-native': 'react-native-web' };

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@expo/vector-icons') {
      return { url: 'virtual:expo-vector-icons', shortCircuit: true };
    }
    const alias = ALIASES[specifier];
    if (alias) return nextResolve(alias, context);
    if (specifier.startsWith('.') && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      for (const ext of ['.ts', '.tsx']) {
        try {
          return nextResolve(specifier + ext, context);
        } catch { /* try next extension */ }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'virtual:expo-vector-icons') {
      return {
        format: 'module',
        source: "export const Ionicons = () => null; Ionicons.font = {}; export default { Ionicons };",
        shortCircuit: true,
      };
    }
    if (/\.tsx?$/.test(url)) {
      const { source } = nextLoad(url, { ...context, format: 'module' });
      const compiled = ts.transpileModule(String(source), {
        fileName: url,
        compilerOptions: {
          jsx: ts.JsxEmit.ReactJSX,
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          verbatimModuleSyntax: false,
        },
      });
      return { format: 'module', source: compiled.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
