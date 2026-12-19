import { createContext, createElement, useContext, useSyncExternalStore } from "react";
import { createClient } from "./index.js";

const ClientContext = createContext(null);

/**
 * Create the client and return a provider component that shares it with the hooks below.
 * The client is also available as `FlagsProvider.client`.
 *
 *   const FlagsProvider = createFlagsProvider(clientSideId, context, options);
 *   root.render(<FlagsProvider><App /></FlagsProvider>);
 */
export function createFlagsProvider(clientSideId, context, options) {
  const client = createClient(clientSideId, context, options);
  function FlagsProvider({ children }) {
    return createElement(ClientContext.Provider, { value: client }, children);
  }
  FlagsProvider.client = client;
  return FlagsProvider;
}

/** The client itself, for identify() and track(). */
export function useFlagsClient() {
  const client = useContext(ClientContext);
  if (!client) throw new Error("wrap your app in the provider from createFlagsProvider");
  return client;
}

/** Re-render whenever the client gets new values. */
function useClient() {
  const client = useFlagsClient();
  useSyncExternalStore(client.subscribe, client.getVersion);
  return client;
}

/** `{ status, error }`; status is "initializing", "complete", "timeout" or "failed". */
export function useInitializationStatus() {
  const client = useClient();
  return { status: client.status, error: client.error };
}

/** `{ value, variation, reason }` for one flag. */
export function useVariationDetail(key, fallback) {
  return useClient().variationDetail(key, fallback);
}

/** Like useVariationDetail, but a value of the wrong type gives the fallback. */
function typedVariation(type) {
  return (key, fallback) => {
    const { value } = useVariationDetail(key, fallback);
    const actual = typeof value === "object" && value !== null ? "json" : typeof value;
    return actual === type ? value : fallback;
  };
}

export const useBoolVariation = typedVariation("boolean");
export const useStringVariation = typedVariation("string");
export const useNumberVariation = typedVariation("number");
export const useJsonVariation = typedVariation("json");
