# GitHub App credentials in TEST

The [GitHub integration](github-app.md) uses a standard AWS Systems Manager Parameter Store `SecureString` per registration. It uses the AWS-managed regional key and the standard throughput option. Repositories share the same registration. The application looks up the current registration from the TEST registry with a strongly consistent read. A digest of its version selects an immutable parameter. The runtime can read a single parameter per request and create new ones within the dedicated path. It has no overwrite, parent traversal or deletion grant from this stack.

## Existing registration

Use the approved TEST account and region. Check IAM grants for the parent parameter path, including recursive reads outside the runtime role. Avoid broad decryption and read grants. Keep AWS debugging disabled and never print parameter or secret contents. Use a private operator terminal, Node 24 and installed dependencies. The migration operator needs access to the TEST stack metadata and registry, the current secret version and the destination parameter. Only the copy step writes data.

1. Update the existing [GitHub stack](../infra/testing-github.yaml) using its existing execution role, preserving the intended schedule state and explicitly setting `LegacySecret=Transition`. Check the change set. It must preserve the existing secret and add the scoped SSM permissions. The fallback schedule changes to every 30 minutes. Keep webhooks enabled.
2. Run `node --use-system-ca scripts/migrate-github-storage.mjs check`. It checks the active pinned version, shape, RSA key and 4096-byte UTF-8 size limit. Stop on failure or a mismatched destination.
3. Run `node --use-system-ca scripts/migrate-github-storage.mjs copy`, then `node --use-system-ca scripts/migrate-github-storage.mjs verify`. An identical copy is reused. The script decrypts and compares the bytes in memory and rechecks the registry version. A mismatch or ambiguous result must be investigated before retirement. Never overwrite the target or retry with a different source version without reviewing registration state.
4. Promote the compatible service through development and TEST. In TEST verify the application on the selected repositories, redeliver a test ping and confirm a signed response. A missing parameter can use the legacy read grant during transition. Access denial, invalid data and decryption failures stop the operation.
5. After verification update the same stack with `LegacySecret=Retired`. Review removal of the legacy policy and removal of the old resource from CloudFormation management with retention. Confirm the application still verifies and signed events work. The stack now grants only the scoped parameter operations. Fresh installations start in this mode and skip migration.
6. The retained secret continues to incur storage charges. After checking that no consumers still need it and obtaining retirement authorization, schedule deletion of only that retained secret with a 30-day recovery window. Confirm the deletion date through metadata. [AWS suspends charges while deletion is scheduled](https://docs.aws.amazon.com/secretsmanager/latest/userguide/manage_delete-secret.html). Never force immediate deletion.

## Rollback

Before retirement the preceding service can still read the original version. After retirement, restore the retained secret first if it has a pending deletion, verify the same active registration using the migration check and deploy `LegacySecret=Restore` before rolling back the service. Restore grants legacy read access without attempting to recreate a retained secret of the same name. Do not switch a retired stack back to Transition. When the recovery window expires, or for a new SSM-only registration, rollback must use a service that supports Parameter Store. Retain the active parameter and the registry throughout.

## Cost and verification

The fallback schedule runs 1,440 times per 30-day month instead of 8,640. Webhooks can still prompt immediate checks. [Standard parameters at standard throughput](https://aws.amazon.com/systems-manager/pricing/) have no additional storage or interaction charge. [AWS KMS](https://aws.amazon.com/kms/pricing/), compute, logs, requests and data usage may still incur charges. [Standard encrypted values](https://docs.aws.amazon.com/systems-manager/latest/userguide/secure-string-parameter-kms-encryption.html) have a 4096-byte limit. The migration cannot silently upgrade to a paid tier.

Run `node --test test/github-storage.test.mjs`, the full test suite and the package build. Tests use generated identities with isolated AWS doubles. They never contact an account or load credentials.
