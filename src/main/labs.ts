// The one place main reads the "experimental features" switch. Read from the live config
// on every call, never cached, so a change in Settings applies to the next connection,
// click or terminal without a restart. The decisions themselves live in labs-pure.ts.
import { getConfig } from './config'
import { labsFromConfig, labsInEffect } from './labs-pure'

/** The remote experiments in effect: their switch in the Alpha menu, and developer mode. */
export function isLabsOn(): boolean {
  const config = getConfig()
  return labsInEffect(config.devMode === true, labsFromConfig(config.labs))
}

/** Developer mode: the Alpha menu is unlocked, and the experiments it lists may run. */
export function isDevModeOn(): boolean {
  return getConfig().devMode === true
}
