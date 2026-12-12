# Broker definitions (copy of Group 4's)

`definitions.json` and `rabbitmq.conf` are copies of Group 4's shared broker setup.

- Source repo: `FEUP-DevOps-26-27/group4`
- Path: `dcn_architecture/local-broker/`
- Commit: `be9aaf0`

Re-sync them when Group 4 changes theirs. Do not edit them by hand.

The local compose broker and the integration-test broker load these files, so they have the same users, permissions, exchanges and queue policies as the shared broker.

Logins we use (Group 4's public local defaults):

| User        | Password                   | Used for                                     |
| ----------- | -------------------------- | -------------------------------------------- |
| `g2-events` | `local-g2-events-password` | the event service                            |
| `g5-places` | `local-g5-places-password` | the mocks and tests acting as Group 5        |
| `dcn_admin` | `local-dev-password`       | the management UI and admin actions in tests |

After upgrading from the old `guest` broker run `docker compose down -v`.
