# Security Policy

This repository is a closed static demo for the fictional Smoky Mountain steakhouse. It has no backend, no accounts, and no working forms.

## Reporting

Report a security concern through the contact in `site/.well-known/security.txt`.

Please include:

- A short description of the issue
- The affected file or page
- Steps to reproduce, if you have them

Do not include exploit payloads that target other systems.

## Scope

In scope:

- The static files under `site/`
- Header, robots, and security.txt configuration
- The test suite that guards those controls

Out of scope:

- The fictional restaurant itself
- Third-party sites linked only as a one-way return to the studio homepage

## Supported state

Only the current default branch is maintained. There are no runtime package dependencies.
