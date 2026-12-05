// Other class message listener;

character.on("cm", async function ({ name, message }) {
  if (
    !partyMems.includes(name) &&
    name !== partyMerchant &&
    message !== "magiport"
  )
    return;
  switch (message.msg || message) {
    case "inv_full_merchant_near":
      log("The merchant is nearby, sending compoundable");

      await Promise.all(
        character.items.map(async (_, index) => {
          const quantity = sendableQuantity(index);
          if (quantity) await send_item(partyMerchant, index, quantity);
        }),
      );
      send_cm(partyMerchant, "inv_ok");
      break;

    case "buy_potions_merchant_near":
      log("Thanks for the potions merchant!");
      send_gold(partyMerchant, 1500000);
      break;

    case "party_heal":
      if (
        is_on_cooldown("partyheal") ||
        character.mp <= partyHealMpFloor()
      )
        break;

      log(`Remotely heal ${name}!`);
      use_skill("partyheal");
      break;

    case "magiport":
      if (character.mp >= magiportMp()) {
        castMagiport(name).catch((e) => console.warn(e));
      }
      break;

    case "dc-harakiri":
      // midasLooting();
      // parent.socket.emit("harakiri");
      break;

    case "loot-before-hopping":
      midasLooting(true);
      if (HARAKIRI_ON_SERVER_HOP) commitHarakiri();
      break;

    default:
      console.warn(`Unidentified MsgCode: ${message}`);
  }
});
