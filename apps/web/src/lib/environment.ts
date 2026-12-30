import { useSyncExternalStore } from 'react';

export type PortalEnvironment = 'production' | 'dev';
export type EnvironmentQueryKey = readonly ['environment', PortalEnvironment, ...unknown[]];

const STORAGE_KEY = 'complao-environment';
const subscribers = new Set<() => void>();
let selected: PortalEnvironment = readInitialEnvironment();

function readInitialEnvironment(): PortalEnvironment {
  try {
    return sessionStorage.getItem(STORAGE_KEY) === 'dev' ? 'dev' : 'production';
  } catch {
    return 'production';
  }
}

export function getEnvironment(): PortalEnvironment {
  return selected;
}

export function setEnvironment(environment: PortalEnvironment) {
  if (selected === environment) return;
  selected = environment;
  try {
    sessionStorage.setItem(STORAGE_KEY, environment);
  } catch {
    // The in-memory selection still works when browser storage is unavailable.
  }
  subscribers.forEach((subscriber) => subscriber());
}

export function useEnvironment(): PortalEnvironment {
  return useSyncExternalStore(
    (subscriber) => {
      subscribers.add(subscriber);
      return () => subscribers.delete(subscriber);
    },
    getEnvironment,
    () => 'production',
  );
}

export function environmentQueryKey(...parts: unknown[]): EnvironmentQueryKey {
  return environmentQueryKeyFor(getEnvironment(), ...parts);
}

export function environmentQueryKeyFor(environment: PortalEnvironment, ...parts: unknown[]): EnvironmentQueryKey {
  return ['environment', environment, ...parts];
}

export function environmentFromQueryKey(key: readonly unknown[]): PortalEnvironment {
  return key[0] === 'environment' && (key[1] === 'production' || key[1] === 'dev') ? key[1] : 'production';
}
