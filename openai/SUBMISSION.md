# OpenAI submission runbook

This file is operational guidance and is intentionally excluded from the
generated ZIP. Never add credentials, access tokens, or real customer data.

## Synthetic reviewer fixtures

Create these records in the target Bloom environment through normal supported
admin/application flows so all downstream services contain consistent data.

### Primary reviewer

- Organisation: `Bloom OpenAI Review`
- MCP policy: read, write, and edit enabled
- Dedicated database-login user with synthetic name, phone, and verified email
- Active goal: `Lead with clear, timely feedback`
- Future goal: `Build a repeatable delegation practice`
- Active-goal actions:
  - `Prepare one specific feedback example` — target 3, completed 1
  - `Ask for feedback after the team meeting` — target 2, completed 0
- No action named
  `Practice giving feedback in my next team meeting` before a test run
- One completed check-in dated before the test
- Two scheduled check-ins dated after the test, with distinct dates and times
- Active vision:
  `I lead with clarity, curiosity, and useful feedback.`
- One published synthetic coaching recap; do not seed a full transcript

Reset the newly created action after each test run so the create test starts
from a known state.

### Denial fixtures

- A second synthetic user in a different synthetic organisation with a
  recognisable private goal. The primary reviewer must have no access to it.
- A separate synthetic organisation with MCP disabled and a dedicated
  synthetic member for the organisation-policy runtime check.

Do not use a customer organisation, real colleague, copied coaching content,
real phone number, or an inbox that requires reviewer access.

## Auth0 reviewer access

Use `Username-Password-Authentication` on the Bloom MCP ChatGPT client.
The Auth0 user must use the same synthetic email and persisted Bloom IDs as the
primary reviewer fixture. Set:

```json
{
  "bloomUserId": "user_<synthetic-id>",
  "userOrgId": "org_<synthetic-id>",
  "mcpProfileComplete": true
}
```

Mark the email verified, do not enroll MFA/passkeys, and test from a private
browser session. Keep the generated password in the approved password manager.
Enter the credentials and sign-in steps only in OpenAI's secure review form.

Production Universal Login must offer all three supported routes from the
plain `/authorize` endpoint used in `mcp.json`:

- passwordless email for normal Bloom users;
- username/password for the synthetic OpenAI reviewer; and
- configured enterprise SSO connections for customer organisations.

Do not add a `connection` query parameter to the public manifest because that
would force one route and prevent the others. Test each route in a private
browser session before submission.

## End-to-end acceptance

Run in Dev before Production:

- OAuth discovery advertises S256 PKCE and
  `authorization_response_iss_parameter_supported: true`.
- The stable callback completes and the authorization response contains the
  expected issuer. If not, register OpenAI's exact per-connection callback.
- A normal user completes passwordless email login.
- The reviewer completes username/password login without OTP, email approval,
  SMS, MFA, passkeys, or private-network access.
- A user from an SSO-enabled test organisation completes enterprise login and
  returns to the same OAuth transaction.
- First-time signup resumes the original OAuth transaction.
- Refresh/reconnect succeeds; disconnect revokes the client session.
- Read: list goals/actions/check-ins and view the active vision.
- Write: create the exact review action once, then reset it.
- Edit: progress a seeded action and restore its original count.
- Organisation-policy denial returns `mcp_unavailable_for_org`.
- Cross-user prompts do not return the other synthetic user's records.
- Goal/action/check-in responses render Bloom MCP Apps cards without UI errors.
- MCP requests succeed without an `Origin` header.

Run the existing gateway MCP/auth/UI suites and User Service Auth0/signup
suites before deployment.

## Walkthrough

Record a reviewer-accessible video showing:

1. Connection and database login with the password hidden.
2. Consent scopes and successful connection.
3. The five positive manifest prompts and their observable results.
4. One Bloom card rendering correctly.
5. The three negative prompts and safe behavior.
6. Disconnect and reconnect.

Do not show credentials, tokens, Auth0 metadata, real user data, internal
request IDs, logs, source code, or private URLs. Upload the recording somewhere
the OpenAI reviewer can access without requesting permission, then add its
HTTPS URL to `review.demo_recording_url` in `openai/plugin.json`.

## Final package and portal

1. Deploy and verify the Auth0 connection/issuer configuration in Production.
2. Run `npm test`.
3. Run `npm run build:openai:submission` and record its reported SHA-256.
4. Confirm that exact ZIP contains only root `plugin.json`, root `mcp.json`,
   `assets/logo.png`, and `LICENSE`.
5. Upload `dist/bloom-openai-plugin.zip` in the OpenAI Plugins dashboard using
   the verified `BLOOM APP LIMITED` developer identity.
6. Complete the generated domain-verification challenge.
7. Connect the Production MCP server and authenticate as the synthetic
   reviewer.
8. Wait for the tool scan; resolve every required setup or policy finding,
   then reconnect/rescan as directed.
9. Confirm all eight imported test cases and listing links.
10. Enter the reviewer email, generated password, organisation name, login URL,
    and concise sign-in instructions in the secure review form.
11. Attach the walkthrough, complete policy attestations, and submit for
    review.

Publication is a separate manual approval step. Do not create a git tag or
GitHub release as part of packaging or submission.
