# Pester v5 unit tests for scripts/azure/deploy-environment.helpers.ps1.
#
# Each helper exists because of a real bug we already shipped -- see
# doc/DEPLOY_OPTIMIZATION.md (2026-05-19 RAE/outputs/StrictMode cascade) for the
# narrative. The tests below pin the contract so a regression on any of the three
# helpers fails CI before the bad patch hits a deploy.

BeforeAll {
  # Enable the same StrictMode the production script uses -- these tests must catch
  # the exact PowerShell behavior that bit us in run 26082842024.
  Set-StrictMode -Version Latest
  $ErrorActionPreference = 'Stop'

  $helpersPath = Join-Path $PSScriptRoot '..\..\scripts\azure\deploy-environment.helpers.ps1'
  . $helpersPath
}

Describe 'Get-DeploymentOutputValue' {
  It 'returns $null when outputs object is $null' {
    Get-DeploymentOutputValue -Outputs $null -Name 'webAppName' | Should -BeNullOrEmpty
  }

  It 'returns $null when outputs is an empty PSCustomObject' {
    $empty = New-Object PSCustomObject
    Get-DeploymentOutputValue -Outputs $empty -Name 'webAppName' | Should -BeNullOrEmpty
  }

  It 'returns $null when the requested property is missing' {
    $other = [PSCustomObject]@{ someOther = [PSCustomObject]@{ value = 'x' } }
    Get-DeploymentOutputValue -Outputs $other -Name 'webAppName' | Should -BeNullOrEmpty
  }

  It 'unwraps ARM-shape { type, value } correctly' {
    $arm = [PSCustomObject]@{ webAppName = [PSCustomObject]@{ type = 'String'; value = 'a2-app-stg' } }
    Get-DeploymentOutputValue -Outputs $arm -Name 'webAppName' | Should -Be 'a2-app-stg'
  }

  It 'returns the raw value when the property is a plain scalar' {
    $raw = [PSCustomObject]@{ webAppName = 'a2-raw' }
    Get-DeploymentOutputValue -Outputs $raw -Name 'webAppName' | Should -Be 'a2-raw'
  }

  It 'does NOT throw under StrictMode when accessing missing properties (regression for run 26082842024)' {
    # This was the bug: $obj.foo.bar throws under StrictMode -Latest if $obj is null OR
    # $obj has no .foo. The helper must succeed silently.
    { Get-DeploymentOutputValue -Outputs $null -Name 'missing' } | Should -Not -Throw
    { Get-DeploymentOutputValue -Outputs (New-Object PSCustomObject) -Name 'missing' } | Should -Not -Throw
  }
}

Describe 'Test-DeploymentFailureIsIdempotent' {
  It 'returns $false when given $null' {
    Test-DeploymentFailureIsIdempotent -FailedOperations $null | Should -BeFalse
  }

  It 'returns $false when given an empty array' {
    Test-DeploymentFailureIsIdempotent -FailedOperations @() | Should -BeFalse
  }

  It 'returns $true when ALL failures are RoleAssignmentExists on roleAssignments' {
    $allRae = @(
      [PSCustomObject]@{ resourceType = 'Microsoft.Authorization/roleAssignments'; errorCode = 'RoleAssignmentExists' },
      [PSCustomObject]@{ resourceType = 'Microsoft.Authorization/roleAssignments'; errorCode = 'RoleAssignmentExists' },
      [PSCustomObject]@{ resourceType = 'Microsoft.Authorization/roleAssignments'; errorCode = 'RoleAssignmentExists' }
    )
    Test-DeploymentFailureIsIdempotent -FailedOperations $allRae | Should -BeTrue
  }

  It 'returns $false when ANY failure is non-RAE (mixed input)' {
    $mixed = @(
      [PSCustomObject]@{ resourceType = 'Microsoft.Authorization/roleAssignments'; errorCode = 'RoleAssignmentExists' },
      [PSCustomObject]@{ resourceType = 'Microsoft.Web/sites';                     errorCode = 'ResourceQuotaExceeded' }
    )
    Test-DeploymentFailureIsIdempotent -FailedOperations $mixed | Should -BeFalse
  }

  It 'returns $false when failure is on the right resource type but wrong errorCode' {
    $wrongCode = @(
      [PSCustomObject]@{ resourceType = 'Microsoft.Authorization/roleAssignments'; errorCode = 'AuthorizationFailed' }
    )
    Test-DeploymentFailureIsIdempotent -FailedOperations $wrongCode | Should -BeFalse
  }

  It 'returns $false when failure has the right errorCode but wrong resource type' {
    # Hypothetical -- RoleAssignmentExists code on some other resource type shouldn't be exempt.
    $wrongType = @(
      [PSCustomObject]@{ resourceType = 'Microsoft.KeyVault/vaults/secrets'; errorCode = 'RoleAssignmentExists' }
    )
    Test-DeploymentFailureIsIdempotent -FailedOperations $wrongType | Should -BeFalse
  }

  It 'matches the real failed-op shape from run 26082016139 (regression)' {
    # This is the exact JSON shape we get from
    # `az deployment operation group list --query "[?properties.provisioningState=='Failed'].{resourceType:..., errorCode:...}"`.
    $realShape = @(
      [PSCustomObject]@{ operationId='F71483A0CC0C165B'; resourceType='Microsoft.Authorization/roleAssignments'; errorCode='RoleAssignmentExists' },
      [PSCustomObject]@{ operationId='884B744D542D1017'; resourceType='Microsoft.Authorization/roleAssignments'; errorCode='RoleAssignmentExists' },
      [PSCustomObject]@{ operationId='E5B6E89894AE9A98'; resourceType='Microsoft.Authorization/roleAssignments'; errorCode='RoleAssignmentExists' }
    )
    Test-DeploymentFailureIsIdempotent -FailedOperations $realShape | Should -BeTrue
  }
}

Describe 'Resolve-AppNames' {
  BeforeAll {
    # Pester v5: variables defined directly inside Describe (outside It / BeforeAll) are
    # in DISCOVERY scope, not run-time scope, so the It blocks below would see them as
    # $null. Putting fixtures here makes them available during It execution.
    $script:stagingApps = @(
      'a2-assessment-platform-stg-app-x6eyx4',
      'a2-assessment-platform-stg-worker-x6eyx4',
      'a2-assessment-platform-stg-parser-x6eyx4'
    )
    $script:prodApps = @(
      'a2-assessment-platform-prd-app-hea5kl',
      'a2-assessment-platform-prd-worker-hea5kl',
      'a2-assessment-platform-prd-parser-hea5kl'
    )
  }

  It 'prefers ARM outputs when all three are present' {
    $outputs = [PSCustomObject]@{
      webAppName    = [PSCustomObject]@{ value = 'a2-from-outputs-app' }
      workerAppName = [PSCustomObject]@{ value = 'a2-from-outputs-worker' }
      parserAppName = [PSCustomObject]@{ value = 'a2-from-outputs-parser' }
    }
    $result = Resolve-AppNames -ArmOutputs $outputs -EnvCode 'stg' -ExistingAppNames $script:stagingApps
    $result.web    | Should -Be 'a2-from-outputs-app'
    $result.worker | Should -Be 'a2-from-outputs-worker'
    $result.parser | Should -Be 'a2-from-outputs-parser'
  }

  It 'falls back to RG enumeration for all three when ARM outputs is $null' {
    $result = Resolve-AppNames -ArmOutputs $null -EnvCode 'stg' -ExistingAppNames $script:stagingApps
    $result.web    | Should -Be 'a2-assessment-platform-stg-app-x6eyx4'
    $result.worker | Should -Be 'a2-assessment-platform-stg-worker-x6eyx4'
    $result.parser | Should -Be 'a2-assessment-platform-stg-parser-x6eyx4'
  }

  It 'fills in only the missing names from RG enumeration (partial-outputs case)' {
    # webAppName in outputs; worker/parser missing -- both should be filled by enumeration.
    $partial = [PSCustomObject]@{
      webAppName = [PSCustomObject]@{ value = 'a2-from-outputs-app' }
    }
    $result = Resolve-AppNames -ArmOutputs $partial -EnvCode 'stg' -ExistingAppNames $script:stagingApps
    $result.web    | Should -Be 'a2-from-outputs-app'                            # from outputs
    $result.worker | Should -Be 'a2-assessment-platform-stg-worker-x6eyx4'       # from fallback
    $result.parser | Should -Be 'a2-assessment-platform-stg-parser-x6eyx4'       # from fallback
  }

  It 'returns null for names that are missing from BOTH outputs and the existing-name list' {
    $result = Resolve-AppNames -ArmOutputs $null -EnvCode 'stg' -ExistingAppNames @('some-unrelated-app')
    $result.web    | Should -BeNullOrEmpty
    $result.worker | Should -BeNullOrEmpty
    $result.parser | Should -BeNullOrEmpty
  }

  It 'matches "prd" pattern when EnvCode is prd' {
    $result = Resolve-AppNames -ArmOutputs $null -EnvCode 'prd' -ExistingAppNames $script:prodApps
    $result.web    | Should -Be 'a2-assessment-platform-prd-app-hea5kl'
    $result.worker | Should -Be 'a2-assessment-platform-prd-worker-hea5kl'
    $result.parser | Should -Be 'a2-assessment-platform-prd-parser-hea5kl'
  }

  It 'does NOT throw under StrictMode when ArmOutputs is null (regression for run 26082842024)' {
    { Resolve-AppNames -ArmOutputs $null -EnvCode 'stg' -ExistingAppNames @() } | Should -Not -Throw
  }
}

Describe 'Get-PostgresPasswordFromConnectionString' {
  It 'returns $null for $null / empty / whitespace input' {
    Get-PostgresPasswordFromConnectionString -ConnectionString $null | Should -BeNullOrEmpty
    Get-PostgresPasswordFromConnectionString -ConnectionString '' | Should -BeNullOrEmpty
    Get-PostgresPasswordFromConnectionString -ConnectionString '   ' | Should -BeNullOrEmpty
  }

  It 'returns $null when the string is not a parseable URI' {
    Get-PostgresPasswordFromConnectionString -ConnectionString 'not a uri at all' | Should -BeNullOrEmpty
  }

  It 'returns $null when there is no userinfo / no password component' {
    Get-PostgresPasswordFromConnectionString -ConnectionString 'postgresql://host:5432/db' | Should -BeNullOrEmpty
    Get-PostgresPasswordFromConnectionString -ConnectionString 'postgresql://justuser@host:5432/db' | Should -BeNullOrEmpty
  }

  It 'extracts a simple password' {
    $cs = 'postgresql://a2admin:SimplePw123@host.postgres.database.azure.com:5432/a2db?sslmode=require'
    Get-PostgresPasswordFromConnectionString -ConnectionString $cs | Should -Be 'SimplePw123'
  }

  It 'URI-decodes a password with special characters (matches Bicep uriComponent round-trip)' {
    $pw = 'P@ss:w0rd/it' + "'" + 's me!#&='
    $enc = [System.Uri]::EscapeDataString($pw)
    $cs = "postgresql://a2admin:${enc}@host.postgres.database.azure.com:5432/a2db?schema=public&sslmode=require"
    Get-PostgresPasswordFromConnectionString -ConnectionString $cs | Should -Be $pw
  }

  It 'does NOT throw under StrictMode on malformed input' {
    { Get-PostgresPasswordFromConnectionString -ConnectionString $null } | Should -Not -Throw
    { Get-PostgresPasswordFromConnectionString -ConnectionString 'garbage' } | Should -Not -Throw
  }
}

Describe 'Resolve-PostgresSkipForCredentialSafety' {
  It 'returns $false when skip was not requested (regardless of passwords)' {
    Resolve-PostgresSkipForCredentialSafety -RequestedSkip $false -ExistingPassword 'x' -DesiredPassword 'x' | Should -BeFalse
  }

  It 'returns $true when skipping and passwords match (skip is safe)' {
    Resolve-PostgresSkipForCredentialSafety -RequestedSkip $true -ExistingPassword 'samePw' -DesiredPassword 'samePw' | Should -BeTrue
  }

  It 'returns $false when skipping but desired password differs (rotation intended)' {
    Resolve-PostgresSkipForCredentialSafety -RequestedSkip $true -ExistingPassword 'oldPw' -DesiredPassword 'newPw' | Should -BeFalse
  }

  It 'returns $false when skipping but existing password is unknown (null/empty -> force update)' {
    Resolve-PostgresSkipForCredentialSafety -RequestedSkip $true -ExistingPassword $null -DesiredPassword 'newPw' | Should -BeFalse
    Resolve-PostgresSkipForCredentialSafety -RequestedSkip $true -ExistingPassword '' -DesiredPassword 'newPw' | Should -BeFalse
  }

  It 'does NOT throw under StrictMode when existing password is null' {
    { Resolve-PostgresSkipForCredentialSafety -RequestedSkip $true -ExistingPassword $null -DesiredPassword 'x' } | Should -Not -Throw
  }
}

Describe 'Test-WaitDeadlineExceeded' {
  # #941-oppfoelger: ventebudsjettet for «serverer appen den nye versjonen?» skal maales i TID.
  #
  # ⚠️ Regresjonen dette vokter mot er ikke en feil i formelen, men i ENHETEN. Budsjettet var 45
  # forsoek, mens kommentaren regnet i minutter (45 x 35 s = ~26 min) -- og 35 s forutsatte at hvert
  # HTTP-kall brukte hele tidsavbruddet. Naar den gamle containeren svarer med en gang, koster et
  # forsoek ~21 s, og de 45 rakk bare ~16 min. Prod-deployen av 2.73.0 ga opp etter 17 min paa en
  # app som var oppe fem minutter senere.
  # Pester v5: variabler maa settes i BeforeAll for aa naa It-blokkene (samme felle som
  # Resolve-AppNames-testen over dokumenterer).
  BeforeAll { $start = [datetime]'2026-09-19T18:38:00Z' }

  It 'er ikke overskredet rett foer fristen' {
    Test-WaitDeadlineExceeded -StartedAt $start -Now $start.AddMinutes(25.9) -MaxWaitMinutes 26 | Should -BeFalse
  }

  It 'er overskredet naar fristen naas' {
    Test-WaitDeadlineExceeded -StartedAt $start -Now $start.AddMinutes(26) -MaxWaitMinutes 26 | Should -BeTrue
  }

  It 'er ikke overskredet etter 45 raske forsoek a 21 sekunder -- tilfellet som ga opp for tidlig' {
    # 45 x 21 s = 15,75 min. Med tellingen var dette slutten paa budsjettet; med fristen er det
    # ti minutter igjen.
    $now = $start.AddSeconds(45 * 21)
    Test-WaitDeadlineExceeded -StartedAt $start -Now $now -MaxWaitMinutes 26 | Should -BeFalse
  }

  It 'er overskredet etter 45 trege forsoek a 35 sekunder -- samme tall, annen virkelighet' {
    # 45 x 35 s = 26,25 min. Bare i DETTE tilfellet betydde tellingen det kommentaren lovet.
    $now = $start.AddSeconds(45 * 35)
    Test-WaitDeadlineExceeded -StartedAt $start -Now $now -MaxWaitMinutes 26 | Should -BeTrue
  }
}

Describe 'Test-RoleAssignmentSucceeded' {
  It 'returns $true when az exited 0 (regardless of output)' {
    Test-RoleAssignmentSucceeded -ExitCode 0 -Output '' | Should -BeTrue
    Test-RoleAssignmentSucceeded -ExitCode 0 -Output 'created' | Should -BeTrue
  }

  It 'returns $true on the idempotent RoleAssignmentExists failure (non-zero exit)' {
    $msg = "ERROR: (RoleAssignmentExists) The role assignment already exists.`nCode: RoleAssignmentExists"
    Test-RoleAssignmentSucceeded -ExitCode 1 -Output $msg | Should -BeTrue
  }

  It 'returns $false on a genuine failure (non-zero exit, no RoleAssignmentExists)' {
    Test-RoleAssignmentSucceeded -ExitCode 1 -Output 'ERROR: (AuthorizationFailed) does not have authorization' | Should -BeFalse
    Test-RoleAssignmentSucceeded -ExitCode 2 -Output '' | Should -BeFalse
  }

  It 'does NOT treat empty output with a non-zero exit as success (invariant #6)' {
    Test-RoleAssignmentSucceeded -ExitCode 1 -Output $null | Should -BeFalse
  }
}

# #1207: loggen til en utrulling er aapen for alle. Navnene her er oppdiktede.
Describe 'Get-ResourceNameSuffix' {
  It 'gir de seks tegnene Bicep legger bakerst i navnet' {
    Get-ResourceNameSuffix 'eksempel-navn-abc234' | Should -Be 'abc234'
  }

  It 'gir tom tekst uten en slik ende' {
    Get-ResourceNameSuffix '' | Should -Be ''
    Get-ResourceNameSuffix 'eksempel-prd-app' | Should -Be ''
  }
}

Describe 'Get-LogMaskCommands' {
  It 'gir en kommando per verdi, uten gjentakelser' {
    $commands = @(Get-LogMaskCommands -Values @('rg-eksempel', 'abc234', 'abc234'))
    $commands | Should -Be @('::add-mask::rg-eksempel', '::add-mask::abc234')
  }

  It 'hopper over tomme og korte verdier, som ville skjult vanlige ord i hele loggen' {
    @(Get-LogMaskCommands -Values @('', $null, '*', ' ab ')).Count | Should -Be 0
  }
}

Describe 'Skript uten navn paa ressurser stopper og sier hva som mangler' {
  It 'create-logical-export.ps1' {
    { & "$PSScriptRoot/../../scripts/azure/create-logical-export.ps1" } | Should -Throw '*-ResourceGroup, -ServerName, -StorageAccountName*ENVIRONMENTS.local.md*'
  }

  It 'create-logical-export.ps1 uten opplasting trenger ikke lagringskontoen' {
    { & "$PSScriptRoot/../../scripts/azure/create-logical-export.ps1" -SkipUpload } | Should -Throw 'Missing: -ResourceGroup, -ServerName. *'
  }

  # Skriptet stopper med en gang paa Windows, foer det ser paa navnene.
  It 'deploy-environment.ps1 uten ressursgruppe' -Skip:(-not ($IsLinux -or $IsMacOS)) {
    { & "$PSScriptRoot/../../scripts/azure/deploy-environment.ps1" -SubscriptionId 'x' -EnvironmentName 'production' -Location 'x' } | Should -Throw '*ResourceGroupName is missing*'
  }

  It 'deploy-environment.ps1 uten ressursgruppe for sikkerhetskopi, ved full utrulling av prod' -Skip:(-not ($IsLinux -or $IsMacOS)) {
    { & "$PSScriptRoot/../../scripts/azure/deploy-environment.ps1" -SubscriptionId 'x' -EnvironmentName 'production' -Location 'x' -ResourceGroupName 'rg-x' `
        -EntraTenantId 'x' -EntraClientId 'x' -EntraAudience 'x' -PostgresAdministratorPassword 'x' } | Should -Throw '*AZURE_BACKUP_RESOURCE_GROUP*'
  }
}
