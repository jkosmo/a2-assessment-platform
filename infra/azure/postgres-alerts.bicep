// #1219: varsler for tilkoblingene til databasen.
//
// 27.12.2026 brukte Azures egen driftsbruker opp plassene i databasen. Målingen `active_connections` ble borte 17:52, to og en halv
// time før brukerne fikk feil, og sto da på 28. Et varsel bare på antallet ville derfor ikke gått; det er den manglende målingen som
// er tegnet. På 29 dager var den borte bare den ene gangen.
//
// Egen fil med vilje: den kan rulles ut alene (`az deployment group create`), uten å røre databasen, appen eller app-innstillingene.
// `main.bicep` bruker den samme fila, så en full utrulling gir det samme.

@description('Miljø: staging eller production.')
param environmentName string

@description('Region for varselet som leser loggen.')
param location string = resourceGroup().location

@description('Navnet på databaseserveren. Den må finnes fra før.')
param postgresServerName string

@description('Navnet på Log Analytics-arbeidsområdet. Det må finnes fra før.')
param logAnalyticsWorkspaceName string

@description('Hvem som får varselet. Tom: varselet lages, men sendes ikke.')
param actionGroupName string = ''

@description('Taket for appen er 35: max_connections (50) minus 15 reserverte. Høyeste snitt på 29 dager med vanlig drift var 29,5.')
param connectionAlertThreshold int = 31

param appNamePrefix string = 'a2-assessment-platform'
param costCenter string = 'a2-assessment-platform'
param owner string = 'engineering'

var envCode = environmentName == 'production' ? 'prd' : 'stg'
var tags = {
  environment: environmentName
  costCenter: costCenter
  owner: owner
}

// `summarize count()` uten `by` gir alltid én rad, også uten treff. Derfor går varselet når det IKKE finnes noen målinger.
var metricMissingQuery = '''
AzureMetrics
| where TimeGenerated > ago(30m)
| where ResourceProvider =~ "MICROSOFT.DBFORPOSTGRESQL" and MetricName =~ "active_connections"
| where Maximum > 0
| summarize measurements = count()
| where measurements == 0
'''

resource postgresServer 'Microsoft.DBforPostgreSQL/flexibleServers@2025-08-01' existing = {
  name: postgresServerName
}

resource logAnalyticsWorkspace 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = {
  name: logAnalyticsWorkspaceName
}

resource actionGroup 'Microsoft.Insights/actionGroups@2023-01-01' existing = if (!empty(actionGroupName)) {
  name: actionGroupName
}

resource postgresDiagnostics 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  name: '${postgresServerName}-diagnostics'
  scope: postgresServer
  properties: {
    workspaceId: logAnalyticsWorkspace.id
    metrics: [
      {
        category: 'AllMetrics'
        enabled: true
      }
    ]
  }
}

resource connectionsHighAlert 'Microsoft.Insights/metricAlerts@2018-03-01' = {
  name: toLower('${appNamePrefix}-${envCode}-db-connections-high')
  location: 'global'
  tags: tags
  properties: {
    description: 'Databasen nærmer seg taket på 35 tilkoblinger. Se OPERATIONS_RUNBOOK.md, «Database connections are used up» (#1219).'
    severity: 2
    enabled: true
    scopes: [
      postgresServer.id
    ]
    evaluationFrequency: 'PT5M'
    windowSize: 'PT15M'
    criteria: {
      'odata.type': 'Microsoft.Azure.Monitor.SingleResourceMultipleMetricCriteria'
      allOf: [
        {
          criterionType: 'StaticThresholdCriterion'
          name: 'active-connections'
          metricNamespace: 'Microsoft.DBforPostgreSQL/flexibleServers'
          metricName: 'active_connections'
          operator: 'GreaterThan'
          threshold: connectionAlertThreshold
          timeAggregation: 'Average'
        }
      ]
    }
    autoMitigate: true
    actions: empty(actionGroupName) ? [] : [
      {
        actionGroupId: actionGroup.id
      }
    ]
  }
}

resource connectionMetricMissingAlert 'Microsoft.Insights/scheduledQueryRules@2021-08-01' = {
  name: toLower('${appNamePrefix}-${envCode}-db-connections-missing')
  location: location
  tags: tags
  properties: {
    displayName: 'Databasens måling av tilkoblinger er borte'
    description: 'Azure har ikke målt tilkoblingene på 30 minutter. Se OPERATIONS_RUNBOOK.md, «Database connections are used up» (#1219).'
    severity: 1
    enabled: true
    scopes: [
      logAnalyticsWorkspace.id
    ]
    evaluationFrequency: 'PT15M'
    windowSize: 'PT30M'
    criteria: {
      allOf: [
        {
          query: metricMissingQuery
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
          failingPeriods: {
            numberOfEvaluationPeriods: 1
            minFailingPeriodsToAlert: 1
          }
        }
      ]
    }
    autoMitigate: true
    actions: {
      actionGroups: empty(actionGroupName) ? [] : [actionGroup.id]
    }
  }
  dependsOn: [
    postgresDiagnostics
  ]
}
