# AUTH / CERT files

This directory is reserved for authentication files supplied by the device manufacturer or an authorized service provider.

## Important

- Do not commit private AUTH, CERT, signing keys, or customer-specific credentials to this public repository.
- Place a locally obtained, officially authorized file here only on your own working copy.
- A filename containing a chipset name (for example, MT6761) does not prove that the credential is authentic or compatible with a particular phone.
- MTKWeb must treat AUTH/CERT as opaque input and must not generate signatures, forge credentials, bypass SLA/DAA, or disable the target's security checks.
- A valid AUTH file does not necessarily satisfy DAA. Device, vendor, security-generation, and DA compatibility must be confirmed by the issuing authority.

The web app should ask the user to select an authorized file at runtime rather than download credentials from this repository.
