locals {
  apps = {
    for app in yamldecode(file("${path.module}/apps.yaml")).apps : app.prefix => {
      name           = "${app.prefix}-k8s-oauth"
      group          = app.group
      redirect_uris  = app.redirect_uris
      role           = try(app.role, null)
      role_id        = try(uuidv5("url", "${app.prefix}-k8s-oauth/${app.role}"), null)
      secret_version = try(app.secret_version, 1)
    }
  }

  members = merge([
    for prefix, group in data.azuread_group.users : {
      for object_id in group.members : "${prefix}/${object_id}" => {
        app       = prefix
        object_id = object_id
      }
    }
  ]...)

  # Used by Entra when an app has no roles of its own
  default_role_id = "00000000-0000-0000-0000-000000000000"
}

data "azuread_client_config" "current" {}

data "azuread_group" "users" {
  for_each = local.apps

  display_name     = each.value.group
  security_enabled = true
}

resource "azuread_application" "app" {
  for_each = local.apps

  display_name     = each.value.name
  sign_in_audience = "AzureADMyOrg"
  owners           = [data.azuread_client_config.current.object_id]

  dynamic "app_role" {
    for_each = each.value.role == null ? [] : [each.value.role]

    content {
      id                   = each.value.role_id
      allowed_member_types = ["User"]
      display_name         = app_role.value
      description          = "${app_role.value} access to ${each.key}"
      value                = app_role.value
    }
  }

  lifecycle {
    ignore_changes = [web] # Managed by azuread_application_redirect_uris below
  }
}

# Separate from the app because azuread_application rejects addresses without a path,
# such as https://kiali.andriusdalgeda.com
resource "azuread_application_redirect_uris" "web" {
  for_each = local.apps

  application_id = azuread_application.app[each.key].id
  type           = "Web"
  redirect_uris  = each.value.redirect_uris
}

# Grafana's addresses were first created as part of the app. Delete this block once it
# has been applied.
import {
  to = azuread_application_redirect_uris.web["grafana"]
  id = "${azuread_application.app["grafana"].id}/redirectUris/Web"
}

resource "azuread_service_principal" "app" {
  for_each = local.apps

  client_id                    = azuread_application.app[each.key].client_id
  owners                       = [data.azuread_client_config.current.object_id]
  app_role_assignment_required = true # Only members of the group can log in
}

# Entra's free plan can't assign a group to an app, so each member is assigned instead
resource "azuread_app_role_assignment" "member" {
  for_each = local.members

  app_role_id         = coalesce(local.apps[each.value.app].role_id, local.default_role_id)
  principal_object_id = each.value.object_id
  resource_object_id  = azuread_service_principal.app[each.value.app].object_id
}

resource "azuread_application_password" "app" {
  for_each = local.apps

  application_id = azuread_application.app[each.key].id
  display_name   = "terraform"

  rotate_when_changed = {
    version = each.value.secret_version
  }
}

resource "azurerm_key_vault_secret" "client_id" {
  for_each = local.apps

  name         = "${upper(each.key)}-OPENID-CLIENTID"
  value        = azuread_application.app[each.key].client_id
  key_vault_id = var.key_vault_id
}

resource "azurerm_key_vault_secret" "client_secret" {
  for_each = local.apps

  name         = "${upper(each.key)}-OIDC-CLIENT-SECRET"
  value        = azuread_application_password.app[each.key].value
  key_vault_id = var.key_vault_id
}
