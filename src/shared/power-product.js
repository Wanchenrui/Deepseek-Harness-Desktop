const POWER_PROFILE = 'power';
const PID_RECORD_VERSION = 2;
const SEALED_PROFILE_ERROR = 'POWER_PROFILE_SEALED';

function powerProfileArgs(host, port) {
  return [
    '--profile',
    POWER_PROFILE,
    '--host',
    String(host),
    '--port',
    String(Number(port)),
  ];
}

function sealedPluginMutationResult() {
  return {
    ok: false,
    code: SEALED_PROFILE_ERROR,
    error: 'Power 产品使用固定 power profile，禁止安装或卸载插件',
  };
}

module.exports = {
  PID_RECORD_VERSION,
  POWER_PROFILE,
  SEALED_PROFILE_ERROR,
  powerProfileArgs,
  sealedPluginMutationResult,
};
