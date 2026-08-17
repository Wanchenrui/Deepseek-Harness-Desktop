# Desktop security model

This desktop fork treats the bundled Harness Web UI and every community Web Client plugin as renderer content, not as the operating-system authority.

## Enforced boundaries

- The Harness server may bind only to `127.0.0.1` or `localhost`. Navigation is limited to the exact selected Harness origin and the two packaged renderer documents.
- IPC accepts only top-level frames with a recognized document role. The configuration payload exposes credential-presence booleans, never the API Key or GitHub Token value.
- Web content may change only the marketplace GitHub Token, after a native confirmation. It cannot change the workspace, executable paths, startup behavior, or API Key through the generic bridge.
- The product always boots `dsh --profile power`; source, installed-CLI, and `npx` launch records cannot select another profile.
- Workspace selection is canonicalized and rejected before directory creation, runtime extraction, spawn, or RPC registration when it equals, contains, or is contained by source, bundled-Harness, packaged-resource, or extracted-runtime roots. The validated canonical path is the only path later used as process cwd and workspace identity.
- The plugin catalog is read-only. The preload exposes no plugin installation/removal API, while the main-process endpoints remain registered only to return the stable `POWER_PROFILE_SEALED` denial after renderer-role validation.
- The desktop shell kills a stale process only when its versioned PID record, `power` profile, process image, exact recorded arguments, loopback host, port, and active listener all match the process it launched. An unrelated listener causes selection of another port.
- Browser permission requests are denied except sanitized clipboard writes from the exact Harness origin. Downloads always require a native save-file choice.

## Trust that remains

Every plugin already present in the sealed `power` profile runs with the Harness process and can use the capabilities granted by that profile. Changing the profile manually outside the desktop product is outside this boundary and must be reviewed as a product configuration change.

The locally produced NSIS installer is unsigned unless a Windows code-signing certificate is supplied to the build environment. Verify the artifact hash through a trusted release channel before distribution.

## Power-electronics boundary

The bundled Power Workbench is presentation-only. It contains no device transport, PWM/relay/protection register access, target flashing, or hardware command path. A future hardware integration must put physical execution behind one explicit host-side owner with state permission, protection, audit, and low-power validation; a renderer plugin must never own direct physical actuation.
