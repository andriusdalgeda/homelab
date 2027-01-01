terraform {
  required_version = ">= 1.9"

  required_providers {
    azuread = {
      source  = "hashicorp/azuread"
      version = "~> 3.10"
    }
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.16"
    }
  }

  # Storage account and container are passed in by the pipeline
  backend "azurerm" {
    key              = "app-registrations.tfstate"
    use_azuread_auth = true
  }
}

provider "azuread" {}

provider "azurerm" {
  # The pipeline identity only has access to the key vault, not the subscription
  resource_provider_registrations = "none"

  features {
    key_vault {
      purge_soft_deleted_secrets_on_destroy = false
    }
  }
}
