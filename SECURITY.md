# Security

## Reporting a vulnerability

Do not open a public issue. Use
[Report a vulnerability](https://github.com/harkham/ava/security/advisories/new) in the Security tab: only the
maintainer can read it.

Say which version you use (it is shown at the bottom of the menu), how to reproduce the problem, and what an attacker
could do with it. Use made-up data, and leave out keys, tokens and personal content.

## Supported versions

Fixes go into the [latest release](https://github.com/harkham/ava/releases/latest). Update before you report a problem.

## What helps most

- a way around sign-in, or a page or route that answers without a session;
- a secret from the vault that reaches the interface, the logs or the model;
- an agent that acts without the approval its settings ask for, for example after reading a malicious text;
- a file read or written outside the folders an agent may use.

[How it works](docs/how-it-works.md) describes these protections and their known limits.
