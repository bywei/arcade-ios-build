import Foundation
import GameController

/// 实体手柄接入：MFi / Xbox / DualShock / Switch Pro 等通过系统蓝牙配对后自动生效。
/// 按键按 libretro joypad 位序合并成掩码，与触屏手柄走同一个会话入口；
/// 联机时 `GameSession.press` 只记录本地掩码，因此手感与安卓一致。
final class GamepadBridge: ObservableObject {
    static let shared = GamepadBridge()

    /// 已连接手柄名称，用于在游戏页与设置页显示状态。
    @Published private(set) var connectedNames: [String] = []
    /// 会话按键出口：进入游戏页挂上，离开时置空。
    var onButton: ((UInt32, Bool) -> Void)?

    private var observers: [NSObjectProtocol] = []
    private var bound: Set<ObjectIdentifier> = []
    private var dpadBits: UInt32 = 0
    private var stickBits: UInt32 = 0
    private var buttonBits: UInt32 = 0
    private var lastSent: UInt32 = 0

    private init() {
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: .GCControllerDidConnect, object: nil, queue: .main) { [weak self] _ in
            self?.refresh()
        })
        observers.append(center.addObserver(forName: .GCControllerDidDisconnect, object: nil, queue: .main) { [weak self] _ in
            self?.refresh()
            self?.releaseAll()
        })
        refresh()
        GCController.startWirelessControllerDiscovery {}
    }

    deinit {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        GCController.stopWirelessControllerDiscovery()
    }

    /// 重新扫描已连接手柄，补齐新设备的按键回调。
    func refresh() {
        let controllers = GCController.controllers()
        connectedNames = controllers.map { $0.vendorName ?? ($0.productCategory.isEmpty ? "手柄" : $0.productCategory) }
        for (index, controller) in controllers.enumerated() {
            bind(controller, index: index)
        }
        if controllers.isEmpty { releaseAll() }
    }

    /// 松开全部按键：手柄断开或退出游戏时避免“按键卡住”。
    func releaseAll() {
        dpadBits = 0; stickBits = 0; buttonBits = 0
        if lastSent != 0 {
            for bit in 0..<16 where lastSent & (UInt32(1) << UInt32(bit)) != 0 {
                onButton?(UInt32(bit), false)
            }
            lastSent = 0
        }
    }

    // MARK: - 绑定

    private func bind(_ controller: GCController, index: Int) {
        let key = ObjectIdentifier(controller)
        controller.playerIndex = index == 0 ? .index1 : .index2
        guard !bound.contains(key) else { return }
        guard let pad = controller.extendedGamepad else {
            // 简易手柄只提供方向键与两个主键，够玩街机与掌机。
            if let micro = controller.microGamepad {
                micro.reportsAbsoluteDpadValues = true
                micro.dpad.valueChangedHandler = { [weak self] _, x, y in
                    self?.applyDpad(x: x, y: y)
                }
                micro.buttonA.valueChangedHandler = buttonHandler(8)
                micro.buttonX.valueChangedHandler = buttonHandler(0)
                bound.insert(key)
            }
            return
        }
        pad.buttonA.valueChangedHandler = buttonHandler(8)
        pad.buttonB.valueChangedHandler = buttonHandler(0)
        pad.buttonX.valueChangedHandler = buttonHandler(9)
        pad.buttonY.valueChangedHandler = buttonHandler(1)
        pad.dpad.valueChangedHandler = { [weak self] _, x, y in self?.applyDpad(x: x, y: y) }
        pad.leftThumbstick.valueChangedHandler = { [weak self] _, x, y in self?.applyStick(x: x, y: y) }
        pad.leftShoulder.valueChangedHandler = buttonHandler(10)
        pad.rightShoulder.valueChangedHandler = buttonHandler(11)
        pad.leftTrigger.valueChangedHandler = buttonHandler(12)
        pad.rightTrigger.valueChangedHandler = buttonHandler(13)
        pad.buttonMenu.valueChangedHandler = buttonHandler(3)
        if #available(iOS 13.0, *) {
            pad.buttonOptions?.valueChangedHandler = buttonHandler(2)
            pad.buttonHome?.valueChangedHandler = nil
        }
        bound.insert(key)
    }

    private func buttonHandler(_ button: UInt32) -> GCControllerButtonValueChangedHandler {
        { [weak self] _, _, pressed in
            guard let self else { return }
            let bit = UInt32(1) << button
            if pressed { self.buttonBits |= bit } else { self.buttonBits &= ~bit }
            self.settle()
        }
    }

    private func applyDpad(x: Float, y: Float) {
        var bits: UInt32 = 0
        if y > 0.4 { bits |= 1 << 4 }
        if y < -0.4 { bits |= 1 << 5 }
        if x < -0.4 { bits |= 1 << 6 }
        if x > 0.4 { bits |= 1 << 7 }
        dpadBits = bits
        settle()
    }

    private func applyStick(x: Float, y: Float) {
        var bits: UInt32 = 0
        if y > 0.45 { bits |= 1 << 4 }
        if y < -0.45 { bits |= 1 << 5 }
        if x < -0.45 { bits |= 1 << 6 }
        if x > 0.45 { bits |= 1 << 7 }
        stickBits = bits
        settle()
    }

    /// 把当前合并掩码与上一次下发的差异逐位推给会话。
    private func settle() {
        let mask = dpadBits | stickBits | buttonBits
        let changed = mask ^ lastSent
        guard changed != 0 else { return }
        for bit in 0..<16 {
            let flag = UInt32(1) << UInt32(bit)
            guard changed & flag != 0 else { continue }
            onButton?(UInt32(bit), mask & flag != 0)
        }
        lastSent = mask
    }
}
