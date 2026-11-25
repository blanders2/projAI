// projAI runs the user's installed `claude`, never the Claude Code binary that
// @anthropic-ai/claude-agent-sdk ships as per-platform optional dependencies
// (~380 MB each). Drop them at install time.
module.exports = {
  hooks: {
    readPackage(pkg) {
      if (pkg.name === "@anthropic-ai/claude-agent-sdk") pkg.optionalDependencies = {};
      return pkg;
    },
  },
};
