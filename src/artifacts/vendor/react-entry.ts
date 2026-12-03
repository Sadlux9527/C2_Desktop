// 成品页面用的 React 19 运行包入口。不进 C2 界面的构建：
// pnpm build:artifact-react 打成 IIFE（vendor/react.iife.js，提交进仓库），build.ts 懒加载后内联进成品页面。
import * as React from "react";
import * as ReactDOM from "react-dom";
import * as ReactDOMClient from "react-dom/client";

(window as unknown as { C2React: unknown }).C2React = { React, ReactDOM, ReactDOMClient };
