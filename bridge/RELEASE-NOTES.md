# Release 0.1.0 — private pilot handoff

This release packages the working two-person bridge with deployment-specific configuration, its own installer/data directory, verified account enrollment, and setup/operations/test instructions.

The runtime derives from the current text, native-file, Office-preview, GIF and reaction repairs. Only allowlisted source modules were copied. Original credentials, private certificates, encryption keys, queues, logs, message evidence, cached images, vendor installers and historical repair copies are excluded. Source origins and hashes are recorded in `BUILD-PROVENANCE.json`; the complete release is listed in `MANIFEST.json`.

Automated testing uses fake providers and disposable local state. The installation/service path is exercised with a fake home and mocked LaunchAgent controls. A recipient must complete actual provider consent and live client-origin acceptance with their own accounts; that has not been performed for an unknown recipient’s organization.

The existing development bridge is not upgraded or restarted by building this package. The new release uses its own service label and default port, and rejects the old development service’s ports.

## License and distribution status

This is a private pilot handoff. A public/open-source or commercial license has not been selected by the project owner. Obtain the owner’s intended terms before public redistribution or product sale. This file does not assign copyright to a newly invented owner or grant rights to Microsoft/Zoom branding or software. The recipient installs Node.js and any Apple tools from their official sources; third-party client installers are not bundled. Provider account/app terms and permissions remain separate.
