import assert from "node:assert/strict";
import { CallError } from "holon-ui/runtime";

export const isCallError = expected => error => {
  const { message, data, cancelled = false, resultType = "complete" } = expected;
  assert.ok(error instanceof CallError);
  assert.equal(error.name, "CallError");
  if (message !== undefined) assert.equal(error.message, message);
  else assert.ok(error.message);
  if ("text" in expected || message !== undefined) assert.equal(error.text, "text" in expected ? expected.text : message);
  assert.deepEqual(error.data, data);
  assert.equal(error.cancelled, cancelled);
  assert.equal(error.result.resultType, resultType);
  if (resultType === "complete") assert.equal(error.result.isError, true);
  return true;
};
