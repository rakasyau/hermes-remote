const { withProjectBuildGradle } = require('expo/config-plugins');

const MARKER = '// [withShortCmakePaths]';
const ANCHOR = 'apply plugin: "expo-root-project"';
const SNIPPET = `${MARKER}
if (System.getProperty("os.name").toLowerCase().contains("win")) {
  subprojects { subproject ->
    def configureShortCmake = { boolean isApp ->
      def androidComponents = subproject.extensions.findByName("androidComponents")
      if (androidComponents != null) {
        androidComponents.finalizeDsl { ext ->
          if (isApp || ext.externalNativeBuild.cmake.path != null) {
            def repoRoot = rootProject.projectDir.parentFile.parentFile
            def shortTag = isApp ? "a" : Integer.toString(Math.abs(subproject.path.hashCode()), 36).take(4)
            ext.externalNativeBuild.cmake.buildStagingDirectory = new File(repoRoot, ".c/" + shortTag)
            ext.defaultConfig.externalNativeBuild.cmake.arguments("-DCMAKE_OBJECT_PATH_MAX=252")
          }
        }
      }
    }
    subproject.plugins.withId("com.android.library") { configureShortCmake(false) }
    subproject.plugins.withId("com.android.application") { configureShortCmake(true) }
  }
}
`;

module.exports = function withShortCmakePaths(config) {
  return withProjectBuildGradle(config, (mod) => {
    if (!mod.modResults.contents.includes(MARKER)) {
      if (mod.modResults.contents.includes(ANCHOR)) {
        mod.modResults.contents = mod.modResults.contents.replace(ANCHOR, `${SNIPPET}\n${ANCHOR}`);
      } else {
        mod.modResults.contents = `${mod.modResults.contents.trimEnd()}\n${SNIPPET}`;
      }
    }
    return mod;
  });
};
