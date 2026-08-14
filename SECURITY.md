# Desktop security model

This desktop fork treats the bundled Harness Web UI and every community Web Client plugin as renderer content, not as the operating-system authority.

## Enforced boundaries

- The Harness server may bind only to `127.0.0.1` or `localhost`. Navigation is limited to the exact selected Harness origin and the two packaged renderer documents.
- IPC accepts only top-level frames with a recognized document role. The configuration payload exposes credential-presence booleans, never the API Key or GitHub Token value.
- Web content may change only the marketplace GitHub Token, after a native confirmation. It cannot change the workspace, executable paths, startup behavior, or API Key through the generic bridge.
- Community installs accept only `github:owner/repo` sources and resolve them to a full 40-character commit SHA before a native confirmation. An `allowBuilds` retry must match the keys from the immediately preceding blocked install and requires a second native confirmation.
- The plugin installer removes environment variables whose names indicate keys, tokens, secrets, passwords, credentials, cookies, authorization values, or private keys.
- The desktop shell kills a stale process only when its PID record, process image, command line, loopback host, port, and active listener all match the process it launched. An unrelated listener causes selection of another port.
- Browser permission requests are denied except sanitized clipboard writes from the exact Harness origin. Downloads always require a native save-file choice.

## Trust that remains

A successfully installed Harness plugin runs with the Harness process and can use the capabilities granted by the active profile. Build scripts explicitly approved through `allowBuilds` run as the current Windows user and can access that user's files. Commit pinning and environment scrubbing improve provenance and accidental secret isolation; they are not an operating-system sandbox. Install only repositories you trust and review updates before approving a new commit.

The locally produced NSIS installer is unsigned unless a Windows code-signing certificate is supplied to the build environment. Verify the artifact hash through a trusted release channel before distribution.

## Power-electronics boundary

The bundled Power Workbench is presentation-only. It contains no device transport, PWM/relay/protection register access, target flashing, or hardware command path. A future hardware integration must put physical execution behind one explicit host-side owner with state permission, protection, audit, and low-power validation; a renderer plugin must never own direct physical actuation.
