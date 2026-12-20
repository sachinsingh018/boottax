import { it, expect } from "vitest";
import { packageActions } from "../lib/package-actions";

const base = {pkg:"zod", ecosystem:"npm", resolvedVersion:"4.6.7", status:"MEASURED", verdict:"MODERATE"} as const;

it("preserves scoped package names and prerelease case without guessing an import", () => {
  const actions = packageActions({...base, pkg:"@scope/tool", resolvedVersion:"1.0.0-RC.2"});
  expect(actions?.commands).toEqual([["npm","npm install -- @scope/tool@1.0.0-RC.2"]]);
  expect(actions?.url).toBe("https://www.npmjs.com/package/@scope/tool/v/1.0.0-RC.2");
  expect(actions?.verdict).toBe("MODERATE");
});
it("pins Python installs independently of the documented import name", () => {
  const actions = packageActions({...base,pkg:"requests",ecosystem:"pypi",resolvedVersion:"2.32.3"});
  expect(actions?.commands.map(row=>row[1])).toEqual(["python -m pip install requests==2.32.3","uv add requests==2.32.3","import requests"]);
});
it("omits unknown import examples, invalid tokens, floating versions and estimates", () => {
  expect(packageActions({...base,resolvedVersion:"5.0.0"})?.docs).toBeUndefined();
  for (const pkg of ["--global","bad;echo","a/b","zod\n"]) expect(packageActions({...base,pkg})).toBeNull();
  expect(packageActions({...base,resolvedVersion:"latest"})).toBeNull();
  expect(packageActions({...base,status:"TIMED_OUT_HEAVY"})).toBeNull();
  expect(packageActions({...base,verdict:undefined as never})).toBeNull();
});
