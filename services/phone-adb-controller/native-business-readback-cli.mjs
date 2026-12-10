#!/usr/bin/env node
import { runCommand } from './native-business-cli.mjs';
runCommand(true).catch(()=>{process.exitCode=1;});
