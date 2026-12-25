import { History } from './history.js';
import { Coder } from './coder.js';
import { VisionInterpreter } from './vision/vision_interpreter.js';
import { Prompter } from '../models/prompter.js';
import { initModes } from './modes.js';
import { initBot } from '../utils/mcdata.js';
import { containsCommand, commandExists, executeCommand, truncCommandMessage, isAction, blacklistCommands } from './commands/index.js';
import { ActionManager } from './action_manager.js';
import { NPCContoller } from './npc/controller.js';
import { MemoryBank } from './memory_bank.js';
import { SelfPrompter } from './self_prompter.js';
import { Voyager } from './voyager.js';
import { Harness } from '../harness/harness.js';
import convoManager from './conversation.js';
import { handleTranslation, handleEnglishTranslation } from '../utils/translator.js';
import { addBrowserViewer } from './vision/browser_viewer.js';
import { serverProxy, sendOutputToServer } from './mindserver_proxy.js';
import settings from './settings.js';
import { Task } from './tasks/tasks.js';
import { speak } from './speak.js';
import { log, validateNameFormat } from './connection_handler.js';
import { startEventLoopStallGuard } from '../utils/event_loop_guard.js';
import { startMainThreadWatchdog, watchdogEvidencePath } from '../utils/main_thread_watchdog.js';
import { inspect } from 'node:util';
import { fatalExit, runUpdateLoop } from './fatal.js';   // fix59
import { logExitCause, writeProcessLoud } from '../process/exit_log.js';
import { applyDisconnect, latchBackendStopping, resumeWhenBackendReady } from '../process/backend_unavailable.js';
import { armBackendReady, requireBackendLogDir, configuredLink } from '../process/backend_ready.js';

// fix274: 30s fired twice during a normal 64s server restart and logged the misses as crashes.
// Default 90s covers that boot; SPAWN_TIMEOUT overrides; genuine stuck logins still exit.
export const DEFAULT_SPAWN_TIMEOUT_S = 90;
export function resolveSpawnTimeoutSeconds(configured, envValue = process.env.SPAWN_TIMEOUT) {
    if (envValue != null && String(envValue).trim() !== '') {
        const n = Number(envValue);
        if (Number.isFinite(n) && n > 0) return n;
    }
    const n = Number(configured);
    if (Number.isFinite(n) && n > 0) return n;
    return DEFAULT_SPAWN_TIMEOUT_S;
}

export class Agent {
    async start(load_mem=false, init_message=null, count_id=0) {
        this.last_sender = null;
        this.count_id = count_id;
        this._disconnectHandled = false;
        this._waitingBackend = false;
        this._backendLogDir = requireBackendLogDir(settings);
        this._link = configuredLink(settings);
        this._backendWatch = null;

        // Initialize components
        this.actions = new ActionManager(this);
        this.prompter = new Prompter(this, settings.profile);
        this.name = (this.prompter.getName() || '').trim();
        console.log(`Initializing agent ${this.name}...`);
        
        // Validate Name Format
        // connection_handler now ensures the message has [LoginGuard] prefix
        const nameCheck = validateNameFormat(this.name);
        if (!nameCheck.success) {
            logExitCause(nameCheck.msg);
            log(this.name, nameCheck.msg);
            process.exit(1);
            return;
        }
        
        this.history = new History(this);
        this.coder = new Coder(this);
        this.npc = new NPCContoller(this);
        this.memory_bank = new MemoryBank();
        this.self_prompter = new SelfPrompter(this);
        // harness: settings.brain selects the brain. 'harness' = typed actions + deterministic planner + state-check
        //          verification, no code generation (notes/HARNESS-PLAN-20261203.md); 'legacy' = the Voyager loop (rollback).
        if (settings.brain === 'harness') {
            settings.allow_insecure_coding = false;   // code generation off in harness v1 (Mo, 3 Dec 2026)
            this.voyager = new Harness(this);
        } else {
            this.voyager = new Voyager(this);
        }
        convoManager.initAgent(this);
        await this.prompter.initExamples();

        // load mem first before doing task
        let save_data = null;
        if (load_mem) {
            save_data = this.history.load();
        }
        let taskStart = null;
        if (save_data) {
            taskStart = save_data.taskStart;
        } else {
            taskStart = Date.now();
        }
        this.task = new Task(this, settings.task, taskStart);
        this.blocked_actions = settings.blocked_actions.concat(this.task.blocked_actions || []);
        blacklistCommands(this.blocked_actions);

        console.log(this.name, 'logging into minecraft...');
        this.bot = initBot(this.name);
        
        const verbatimReason = (reason) => {
            if (reason === undefined || reason === null) return String(reason);
            if (typeof reason === 'string') return reason;
            if (typeof reason === 'bigint') return reason.toString();
            return inspect(reason, { depth: 6, maxArrayLength: 50, breakLength: 120 });
        };

        // Connection Handler. A backend refusal, or a disconnect after the server logged
        // "Stopping server", stays in this process and watches backend_log_dir. The first
        // Done line exits 75 (EX_TEMPFAIL) so launchd respawns once. Anything else exits 1.
        // Duplicate kicked/end/error callbacks do not exit again.
        this._disconnectLatch = { latched: false };
        const onDisconnect = (event, reason) => {
            this._disconnectHandled = true;
            const raw = verbatimReason(reason);
            if (this._backendWatch) this._backendWatch.readNew();
            if (this._backendWatch && this._backendWatch.sawStopping()) {
                const outcome = latchBackendStopping(this._disconnectLatch, event, raw);
                if (outcome.duplicate) return;
                this._waitForBackend(outcome.kind);
                return;
            }
            applyDisconnect(this._disconnectLatch, event, raw, (code, outcome) => {
                if (outcome.kind === 'backend-unavailable') {
                    this._waitForBackend(outcome.kind);
                    return;
                }
                logExitCause(`[connection] ${event}; reason verbatim: ${raw}`);
                log(this.name, `[connection] ${event}; reason verbatim: ${raw}`);
                process.exit(code);
            });
        };
        
        // Bind events
        this.bot.once('kicked', (reason) => onDisconnect('kicked', reason));
        this.bot.once('end', (reason) => onDisconnect('end', reason));
        this.bot.on('error', (err) => onDisconnect('error', err));

        initModes(this);

        this.bot.on('login', () => {
            this._backendWatch = armBackendReady({ logDir: this._backendLogDir });
            console.log(this.name, 'logged in!');
            startMainThreadWatchdog(watchdogEvidencePath(`./bots/${this.name}`));   // fix64: off-thread; the guard below arms it at the keep-alive kick bound
            startEventLoopStallGuard(this.bot);
            serverProxy.login();
            
            // Set skin for profile, requires Fabric Tailor. (https://modrinth.com/mod/fabrictailor)
            if (this.prompter.profile.skin)
                this.bot.chat(`/skin set URL ${this.prompter.profile.skin.model} ${this.prompter.profile.skin.path}`);
            else
                this.bot.chat(`/skin clear`);
        });
		const spawnTimeoutDuration = resolveSpawnTimeoutSeconds(settings.spawn_timeout);
        const spawnTimeout = setTimeout(() => {
            const msg = `Bot has not spawned after ${spawnTimeoutDuration} seconds. Exiting.`;
            logExitCause(msg);
            log(this.name, msg);
            process.exit(1);
        }, spawnTimeoutDuration * 1000);
        this.bot.once('spawn', async () => {
            try {
                clearTimeout(spawnTimeout);
                addBrowserViewer(this.bot, count_id);
                console.log('Initializing vision intepreter...');
                this.vision_interpreter = new VisionInterpreter(this, settings.allow_vision);

                // wait for a bit so stats are not undefined
                await new Promise((resolve) => setTimeout(resolve, 1000));
                
                console.log(`${this.name} spawned.`);
                this.clearBotLogs();
              
                this._setupEventHandlers(save_data, init_message);
                this.startEvents();
              
                if (!load_mem) {
                    if (settings.task) {
                        this.task.initBotTask();
                        this.task.setAgentGoal();
                    }
                } else {
                    // set the goal without initializing the rest of the task
                    if (settings.task) {
                        this.task.setAgentGoal();
                    }
                }

                await new Promise((resolve) => setTimeout(resolve, 10000));
                this.checkAllPlayersPresent();

            } catch (error) {
                logExitCause(`Error in spawn event: ${error instanceof Error ? error.stack : error}`);
                process.exit(1);
            }
        });
    }

    async _setupEventHandlers(save_data, init_message) {
        const ignore_messages = [
            "Set own game mode to",
            "Set the time to",
            "Set the difficulty to",
            "Teleported ",
            "Set the weather to",
            "Gamerule ",
            // fix118: 26.x reworded command feedback and it arrives attributed to the op player,
            // so the 1.20 strings above never match ("Set minecraft:overworld to time marker
            // minecraft:night]", "Gave 1 [Cherry Leaves] to S4ku24_Moonglich]"). The bot was
            // answering these like chat (live: 17:5x, replied !stay(600) twice to a time marker).
            "Set minecraft:",
            "Gave ",
            "Took ",
        ];
        
        const respondFunc = async (username, message) => {
            if (message === "") return;
            if (username === this.name) return;
            if (settings.only_chat_with.length > 0 && !settings.only_chat_with.includes(username)) return;
            try {
                if (ignore_messages.some((m) => message.startsWith(m))) return;

                this.shut_up = false;

                console.log(this.name, 'received message from', username, ':', message);

                if (convoManager.isOtherAgent(username)) {
                    console.warn('received whisper from other bot??')
                }
                else {
                    let translation = await handleEnglishTranslation(message);
                    this.handleMessage(username, translation);
                }
            } catch (error) {
                console.error('Error handling message:', error);
            }
        }

		this.respondFunc = respondFunc;

        this.bot.on('whisper', respondFunc);
        
        this.bot.on('chat', (username, message) => {
            if (serverProxy.getNumOtherAgents() > 0) return;
            // only respond to open chat messages when there are no other agents
            respondFunc(username, message);
        });

        // fix18/fix70: eating is a learned skill, not a reflex; the auto-eat plugin is not loaded at all (utils/mcdata.js)

        if (save_data?.self_prompt) {
            if (init_message) {
                this.history.add('system', init_message);
            }
            await this.self_prompter.handleLoad(save_data.self_prompt, save_data.self_prompting_state);
        }
        if (save_data?.last_sender) {
            this.last_sender = save_data.last_sender;
            if (convoManager.otherAgentInGame(this.last_sender)) {
                const msg_package = {
                    message: `You have restarted and this message is auto-generated. Continue the conversation with me.`,
                    start: true
                };
                convoManager.receiveFromBot(this.last_sender, msg_package);
            }
        }
        else if (init_message) {
            await this.handleMessage('system', init_message, 2);
        }
        else {
            this.openChat("Hello world! I am "+this.name);
        }
    }

    checkAllPlayersPresent() {
        if (!this.task || !this.task.agent_names) {
          return;
        }

        const missingPlayers = this.task.agent_names.filter(name => !this.bot.players[name]);
        if (missingPlayers.length > 0) {
            console.log(`Missing players/bots: ${missingPlayers.join(', ')}`);
            this.cleanKill('Not all required players/bots are present in the world. Exiting.', 4);
        }
    }

    // fix75: every interrupt names its source; it is recorded on the running action (ActionManager.noteInterrupt)
    requestInterrupt(source) {
        this.actions.noteInterrupt(source);
        this.bot.interrupt_code = true;
        // fix120: tell waits that poll no flag (bot.waitForTicks, see utils/interruptible_wait.js)
        // that the interrupt has arrived; the wrapped tick wait resolves on this event.
        this.bot.emit('interrupt_code_set');
        // fix277: stop() / death must always abort an in-flight dig. fix276 skipped
        // stopDigging while _escapeDigging/_surfaceRecovery so a mode tick would not
        // cancel an air-escape carve; that same skip left bot.dig() hanging after
        // death (live 05:01:10 GMT) until action_manager killed the process at 10 s.
        // Surface recovery is protected by not calling stop() on it (shouldHoldSurfaceRecovery);
        // once stop() or death has fired, the dig cannot be allowed to outlive the interrupt.
        this.bot.stopDigging();
        this.bot.collectBlock.cancelTask();
        this.bot.pathfinder.stop();
        this.bot.pathfinder.setGoal(null); // rejects a pending goto at once (stop() waits for the next node)
        this.bot.pvp.stop();
    }

    clearBotLogs() {
        this.bot.output = '';
        this.bot.interrupt_code = false;
    }

    shutUp() {
        this.shut_up = true;
        if (this.self_prompter.isActive()) {
            this.self_prompter.stop(false);
        }
        convoManager.endAllConversations();
    }

    async handleMessage(source, message, max_responses=null) {
        await this.checkTaskDone();
        if (!source || !message) {
            console.warn('Received empty message from', source);
            return false;
        }

        let used_command = false;
        if (max_responses === null) {
            max_responses = settings.max_commands === -1 ? Infinity : settings.max_commands;
        }
        if (max_responses === -1) {
            max_responses = Infinity;
        }

        const self_prompt = source === 'system' || source === this.name;
        const from_other_bot = convoManager.isOtherAgent(source);
        if (self_prompt && this.voyager?.enabled) {   // fix23: in voyager mode the curriculum drives behaviour; system events go to history, no chat-model call
            await this.history.add(source, message);
            console.log(`[fix23] system message kept in history, chat model skipped: ${String(message).slice(0, 80)}`);
            return false;
        }

        if (!self_prompt && !from_other_bot) this.voyager.notePlayerMessage(); // players take priority
        if (!self_prompt && !from_other_bot) { // from user, check for forced commands
            const user_command_name = containsCommand(message);
            if (user_command_name) {
                if (!commandExists(user_command_name)) {
                    this.routeResponse(source, `Command '${user_command_name}' does not exist.`);
                    return false;
                }
                this.routeResponse(source, `*${source} used ${user_command_name.substring(1)}*`);
                if (user_command_name === '!newAction') {
                    // all user-initiated commands are ignored by the bot except for this one
                    // add the preceding message to the history to give context for newAction
                    this.history.add(source, message);
                }
                let execute_res = await executeCommand(this, message);
                if (execute_res) 
                    this.routeResponse(source, execute_res);
                return true;
            }
        }

        if (from_other_bot)
            this.last_sender = source;

        // Now translate the message
        message = await handleEnglishTranslation(message);
        console.log('received message from', source, ':', message);

        const checkInterrupt = () => this.self_prompter.shouldInterrupt(self_prompt) || this.shut_up || convoManager.responseScheduledFor(source);
        
        let behavior_log = this.bot.modes.flushBehaviorLog().trim();
        if (behavior_log.length > 0) {
            // fix96: the whole behaviour log (it was cut to its last 500 chars)
            behavior_log = 'Recent behaviors log: \n' + behavior_log;
            await this.history.add('system', behavior_log);
        }

        // Handle other user messages
        await this.history.add(source, message);
        this.history.save();

        if (!self_prompt && this.self_prompter.isActive()) // message is from user during self-prompting
            max_responses = 1; // force only respond to this message, then let self-prompting take over
        for (let i=0; i<max_responses; i++) {
            if (checkInterrupt()) break;
            let history = this.history.getHistory();
            let res = await this.prompter.promptConvo(history);

            console.log(`${this.name} full response to ${source}: ""${res}""`);

            if (res.trim().length === 0) {
                console.warn('no response')
                break; // empty response ends loop
            }

            let command_name = containsCommand(res);

            let command_only_reply = false;

            if (command_name) { // contains query or command
                res = truncCommandMessage(res); // everything after the command is ignored
                this.history.add(this.name, res);
                
                if (!commandExists(command_name)) {
                    this.history.add('system', `Command ${command_name} does not exist.`);
                    console.warn('Agent hallucinated command:', command_name)
                    continue;
                }

                if (checkInterrupt()) break;
                this.self_prompter.handleUserPromptedCmd(self_prompt, isAction(command_name));

                if (settings.show_command_syntax === "full") {
                    this.routeResponse(source, res);
                }
                else if (settings.show_command_syntax === "shortened") {
                    // show only "used !commandname"
                    let pre_message = res.substring(0, res.indexOf(command_name)).trim();
                    let chat_message = `*used ${command_name.substring(1)}*`;
                    if (pre_message.length > 0)
                        chat_message = `${pre_message}  ${chat_message}`;
                    this.routeResponse(source, chat_message);
                    // fix117: remember when the model gave a command-only reply (no text
                    // for the player); the command's own result is spoken after execution
                    command_only_reply = pre_message.length === 0;
                }
                else {
                    // no command at all
                    let pre_message = res.substring(0, res.indexOf(command_name)).trim();
                    if (pre_message.trim().length > 0)
                        this.routeResponse(source, pre_message);
                }

                // repeat-failure guard: same command+args with same result twice -> block it
                if (this._lastFail && this._lastFail.cmd === res.trim() && this._lastFail.count >= 2) {
                    console.warn('[loop-guard] blocked repeat of failing command:', res.trim());
                    this.history.add('system', 'That command failed twice with the same result; do not repeat it. Tell the player and do something different.');
                    continue;
                }
                let execute_res = await executeCommand(this, res);
                {
                    const r = String(execute_res ?? '');
                    const failed = /could not|couldn't|cannot|can't|not found|no .* found|failed|error|unable|too far/i.test(r);
                    if (failed && this._lastFail && this._lastFail.cmd === res.trim() && this._lastFail.out === r)
                        this._lastFail.count++;
                    else if (failed)
                        this._lastFail = { cmd: res.trim(), out: r, count: 1 };
                    else
                        this._lastFail = null;
                }

                console.log('Agent executed:', command_name, 'and got:', execute_res);
                // fix117: on a command-only reply the player only heard "*used X*",
                // which answers nothing; say what the command actually did.
                if (command_only_reply && execute_res)
                    this.routeResponse(source, String(execute_res));
                used_command = true;

                if (execute_res)
                    this.history.add('system', execute_res);
                else
                    break;
            }
            else { // conversation response
                this.history.add(this.name, res);
                this.routeResponse(source, res);
                break;
            }
            
            this.history.save();
        }

        return used_command;
    }

    async routeResponse(to_player, message) {
        if (this.shut_up) return;
        let self_prompt = to_player === 'system' || to_player === this.name;
        if (self_prompt && this.last_sender) {
            // this is for when the agent is prompted by system while still in conversation
            // so it can respond to events like death but be routed back to the last sender
            to_player = this.last_sender;
        }

        if (convoManager.isOtherAgent(to_player) && convoManager.inConversation(to_player)) {
            // if we're in an ongoing conversation with the other bot, send the response to it
            convoManager.sendToBot(to_player, message);
        }
        else {
            // otherwise, use open chat
            this.openChat(message);
            // note that to_player could be another bot, but if we get here the conversation has ended
        }
    }

    async openChat(message) {
        let to_translate = message;
        let remaining = '';
        let command_name = containsCommand(message);
        let translate_up_to = command_name ? message.indexOf(command_name) : -1;
        if (translate_up_to != -1) { // don't translate the command
            to_translate = to_translate.substring(0, translate_up_to);
            remaining = message.substring(translate_up_to);
        }
        message = (await handleTranslation(to_translate)).trim() + " " + remaining;
        // newlines are interpreted as separate chats, which triggers spam filters. replace them with spaces
        message = message.replaceAll('\n', ' ');

        // fix117: outgoing chat was never logged, so a "bot did not reply" report could
        // not be told apart from a silent send failure; log every outgoing message.
        console.log(`${this.name} says in-game: ${message}`);
        if (settings.only_chat_with.length > 0) {
            for (let username of settings.only_chat_with) {
                this.bot.whisper(username, message);
            }
        }
        else {
            if (settings.speak) {
                speak(to_translate, this.prompter.profile.speak_model);
            }
            if (settings.chat_ingame) {this.bot.chat(message);}
            sendOutputToServer(this.name, message);
        }
    }

    startEvents() {
        // Custom events
        this.bot.on('time', () => {
            if (this.bot.time.timeOfDay == 0)
            this.bot.emit('sunrise');
            else if (this.bot.time.timeOfDay == 6000)
            this.bot.emit('noon');
            else if (this.bot.time.timeOfDay == 12000)
            this.bot.emit('sunset');
            else if (this.bot.time.timeOfDay == 18000)
            this.bot.emit('midnight');
        });

        let prev_health = this.bot.health;
        this.bot.lastDamageTime = 0;
        this.bot.lastDamageTaken = 0;
        this.bot.on('health', () => {
            if (this.bot.health < prev_health) {
                this.bot.lastDamageTime = Date.now();
                this.bot.lastDamageTaken = prev_health - this.bot.health;
            }
            prev_health = this.bot.health;
        });
        // Logging callbacks
        this.bot.on('error' , (err) => {
            console.error('Error event!', err);
        });
        // Use connection handler for runtime disconnects
        this.bot.on('end', (reason) => {
            if (!this._disconnectHandled) {
                const { msg } = handleDisconnection(this.name, reason);
                this.cleanKill(msg);
            }
        });
        this.bot.on('death', () => {
            this.actions.cancelResume();
            this.actions.stop({ kind: 'death', by: 'bot death event' });
        });
        this.bot.on('kicked', (reason) => {
            if (!this._disconnectHandled) {
                const { msg } = handleDisconnection(this.name, reason);
                this.cleanKill(msg);
            }
        });
        this.bot.on('messagestr', async (message, _, jsonMsg) => {
            if (jsonMsg.translate && jsonMsg.translate.startsWith('death') && message.startsWith(this.name)) {
                console.log('Agent died: ', message);
                let death_pos = this.bot.entity.position;
                (this.recentDeaths ||= []).push(`${message} at ${death_pos.x.toFixed(0)},${death_pos.y.toFixed(0)},${death_pos.z.toFixed(0)}`); this.recentDeaths = this.recentDeaths.slice(-3);   // fix18: perception for the curriculum
                this.lastDeath = { t: Date.now(), message, pos: `${death_pos.x.toFixed(0)},${death_pos.y.toFixed(0)},${death_pos.z.toFixed(0)}` };   // fix19: traced failure of the running task
                this.memory_bank.rememberPlace('last_death_position', death_pos.x, death_pos.y, death_pos.z);
                let death_pos_text = null;
                if (death_pos) {
                    death_pos_text = `x: ${death_pos.x.toFixed(2)}, y: ${death_pos.y.toFixed(2)}, z: ${death_pos.z.toFixed(2)}`;
                }
                let dimention = this.bot.game.dimension;
                this.handleMessage('system', `You died at position ${death_pos_text || "unknown"} in the ${dimention} dimension with the final message: '${message}'. Your place of death is saved as 'last_death_position' if you want to return. Previous actions were stopped and you have respawned.`);
            }
        });
        this.bot.on('idle', () => {
            this.bot.clearControlStates();
            this.bot.pathfinder.stop(); // clear any lingering pathfinder
            this.bot.modes.unPauseAll();
            setTimeout(() => {
                if (this.isIdle()) {
                    this.actions.resumeAction();
                }
            }, 1000);
        });

        // Init NPC controller
        this.npc.init();

        // This update loop ensures that each update() is called one at a time, even if it takes longer than the interval
        // fix59: an error in the loop means the agent can no longer act: fail loud and exit 1 (same path as #44 disconnects)
        const INTERVAL = 300;
        setTimeout(() => { runUpdateLoop((delta) => this.update(delta), INTERVAL).catch(e => this.fatal('update loop', e)); }, INTERVAL);

        this.bot.emit('idle');
    }

    // fix59: see fatal.js (same exit path as #44 disconnects)
    fatal(where, err) { fatalExit(this.name, where, err); }

    _waitForBackend(kind) {
        this._waitingBackend = true;
        const line = `[connection] ${kind}; waiting for backend start (${this._backendLogDir}/latest.log); link ${this._link}`;
        logExitCause(line);
        log(this.name, line);
        this.bot.end(kind);
        const waiting = resumeWhenBackendReady({
            logDir: this._backendLogDir,
            latch: this._disconnectLatch,
            watch: this._backendWatch,
            exitFn: (code) => process.exit(code),
            log: (msg) => {
                logExitCause(msg);
                log(this.name, msg);
            },
        });
        waiting.catch((err) => {
            logExitCause(`[connection] backend log watch failed: ${err instanceof Error ? err.stack : err}`);
            process.exit(1);
        });
    }

    async update(delta) {
        if (this._waitingBackend) return;
        await this.bot.modes.update();
        this.self_prompter.update(delta);
        this.voyager.update();
        await this.checkTaskDone();
    }

    isIdle() {
        return !this.actions.executing;
    }
    

    cleanKill(msg='Killing agent process...', code=1) {
        logExitCause(`${msg} (code ${code})`);
        try { this.history.add('system', msg); }
        catch (e) { writeProcessLoud(`history.add failed during shutdown: ${e instanceof Error ? e.stack : e}`); }
        if (!this.bot) writeProcessLoud('no bot to announce the shutdown to');
        else {
            try { this.bot.chat(code > 1 ? 'Restarting.' : 'Exiting.'); }
            catch (e) { writeProcessLoud(`bot.chat failed during shutdown: ${e instanceof Error ? e.stack : e}`); }
        }
        try { this.history.save(); }
        catch (e) { writeProcessLoud(`history.save failed during shutdown: ${e instanceof Error ? e.stack : e}`); }
        process.exit(code);
    }
    async checkTaskDone() {
        if (this.task.data) {
            let res = this.task.isDone();
            if (res) {
                await this.history.add('system', `Task ended with score : ${res.score}`);
                await this.history.save();
                // await new Promise(resolve => setTimeout(resolve, 3000)); // Wait 3 second for save to complete
                console.log('Task finished:', res.message);
                this.killAll();
            }
        }
    }

    killAll() {
        serverProxy.shutdown();
    }
}
