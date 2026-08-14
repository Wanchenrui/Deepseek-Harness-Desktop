function publicConfig(config) {
  return {
    hasApiKey: Boolean(config.apiKey),
    hasGithubToken: Boolean(config.githubToken),
  };
}

module.exports = { publicConfig };
