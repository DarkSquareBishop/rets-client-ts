# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| latest  | yes       |
| < 1.0   | no        |

## Reporting a Vulnerability

**Please do not open a public GitHub issue for security vulnerabilities.**

This library handles MLS credentials (username, password, user-agent secrets) in memory and over HTTPS. If you discover a security issue, report it privately:

- Email: **cassaram09@gmail.com**
- Subject: `[@darksquarebishop/rets-client-ts] Security report`

Include:

- Description of the vulnerability
- Steps to reproduce
- Potential impact
- Suggested fix (if any)

You should receive a response within 7 days. We will coordinate disclosure and a fix before any public announcement.

## Scope

In scope:

- Credential leakage via logging, error messages, or HTTP handling
- Authentication bypass or session handling flaws
- Dependency vulnerabilities in production dependencies

Out of scope:

- Issues with specific MLS server configurations
- Credential theft from the consuming application's environment
- Denial-of-service against third-party RETS servers
